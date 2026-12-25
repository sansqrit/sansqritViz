// A machine's numbers: labelled when invented, dated when measured, and refused when neither the
// physics nor the arithmetic holds.
import assert from 'node:assert/strict';
import { checkProfile, fromTarget, relaxationChannel, profileReport, PROFILE_VERSION, STALENESS } from '../src/contracts/device_profile.js';
import { DEVICES, getDevice } from '../src/core/devices.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const now = Date.parse('2026-12-24T12:00:00Z');
const hoursAgo = (h) => new Date(now - h * 3600000).toISOString();
const measured = (extra = {}) => ({
  provider: 'a provider', name: 'machine-7', version: '1.0.0', qubits: 3,
  connectivity: [[0, 1], [1, 2]], nativeGates: ['rz', 'sx', 'x', 'cx'],
  durations: { oneQubit: 35, twoQubit: 300, measure: 1200 },
  readout: { error: [0.012, 0.009, 0.02] },
  coherence: { t1Us: [120, 95, 140], t2Us: [90, 110, 200] },
  calibratedAt: hoursAgo(2), synthetic: false, source: 'the provider\u2019s calibration endpoint',
  ...extra,
});

check('a measured profile is accepted, and says how old it is', () => {
  const verdict = checkProfile(measured(), { now });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.synthetic, false);
  assert.equal(Math.round(verdict.age.hours), 2);
  assert.match(verdict.reading, /^Measured, 2 hours ago/);
  assert.deepEqual(verdict.warnings, []);
});

check('an invented profile has to say so, and is never presented as a measurement', () => {
  const target = getDevice(DEVICES[0].id);
  const profile = fromTarget(target);
  assert.equal(profile.synthetic, true);
  assert.equal(profile.provider, 'synthetic');
  assert.equal(profile.version, PROFILE_VERSION);
  assert.equal(profile.qubits, target.qubits);
  assert.ok(profile.source.includes(target.id));
  assert.match(profile.source, /not calibration data/);
  const verdict = checkProfile(profile, { now });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.match(verdict.reading, /^Synthetic: every number here was invented/);
  // every illustrative target in the project converts and holds
  for (const device of DEVICES) {
    const out = checkProfile(fromTarget(getDevice(device.id)), { now });
    assert.equal(out.ok, true, `${device.id}: ${out.problems.join('; ')}`);
    assert.equal(out.synthetic, true, `${device.id} must be labelled synthetic`);
  }
  // and a profile that says nothing about where it came from is refused: there is no default
  const silent = { ...profile };
  delete silent.synthetic;
  assert.equal(checkProfile(silent, { now }).ok, false);
  assert.match(checkProfile(silent, { now }).problems[0], /synthetic is required/);
});

check('old calibration warns, very old calibration is refused', () => {
  const fresh = checkProfile(measured({ calibratedAt: hoursAgo(1) }), { now });
  assert.deepEqual(fresh.warnings, []);

  const stale = checkProfile(measured({ calibratedAt: hoursAgo(50) }), { now });
  assert.equal(stale.ok, true, 'still usable');
  assert.equal(stale.warnings.length, 1);
  assert.match(stale.warnings[0], /50 hours old/);
  assert.match(stale.warnings[0], /as it was, not as it is/);

  const ancient = checkProfile(measured({ calibratedAt: hoursAgo(24 * 30) }), { now });
  assert.equal(ancient.ok, false, 'a month-old calibration is refused, not warned about');
  assert.match(ancient.problems[0], /30 days old/);
  assert.match(ancient.problems[0], new RegExp(`Past ${STALENESS.refuseAfterHours / 24} days`));

  // a measured profile with no date at all cannot be judged, so it is refused
  const undated = measured();
  delete undated.calibratedAt;
  assert.match(checkProfile(undated, { now }).problems[0], /has to say when it was calibrated/);
  // a synthetic one needs no date, and is told so if it carries one
  const dated = { ...fromTarget(getDevice(DEVICES[0].id)), calibratedAt: hoursAgo(4000) };
  const out = checkProfile(dated, { now });
  assert.equal(out.ok, true, 'a synthetic profile cannot go stale: there was nothing to measure');
  assert.match(out.warnings[0], /marked synthetic and also carries a calibration time/);
  // and a clock that is wrong is pointed at
  assert.match(checkProfile(measured({ calibratedAt: hoursAgo(-5) }), { now }).warnings[0], /dated in the future/);
});

check('numbers that no machine could have are refused with the reason', () => {
  const impossible = checkProfile(measured({ coherence: { t1Us: [100, 95, 140], t2Us: [250, 110, 200] } }), { now });
  assert.equal(impossible.ok, false);
  assert.match(impossible.problems[0], /T2 cannot be more than twice T1/);
  assert.match(impossible.problems[0], /did not come from one machine/);

  assert.match(checkProfile(measured({ readout: { error: [0.01, 1.4, 0.02] } }), { now }).problems[0], /not a probability/);
  assert.match(checkProfile(measured({ coherence: { t1Us: [0, 95, 140], t2Us: [0, 110, 200] } }), { now }).problems[0], /not a time/);
  assert.match(checkProfile(measured({ connectivity: [[0, 1], [1, 9]] }), { now }).problems[0], /which this machine does not have/);
  assert.match(checkProfile(measured({ coherence: { t1Us: [120, 95], t2Us: [90, 110] } }), { now }).problems[0], /2 entries for 3 qubits/);
  assert.match(checkProfile({ provider: 'x' }, { now }).problems.join(' '), /name is required/);
});

check('the channel a profile implies is complete and completely positive, and that is measured', () => {
  const profile = measured();
  const channel = relaxationChannel(profile, 0, 300);
  assert.equal(channel.kraus.length, 4);
  assert.equal(channel.complete, true, `the Kraus operators must sum to the identity; off by ${channel.completenessError}`);
  assert.ok(channel.completenessError < 1e-12, String(channel.completenessError));
  assert.equal(channel.completelyPositive, true);
  assert.ok(channel.choiEigenvalues.every((v) => v > -1e-9), 'no negative eigenvalue in the Choi matrix');
  // the damping is the physics, not a knob: longer gate, more decay
  const longer = relaxationChannel(profile, 0, 3000);
  assert.ok(longer.gamma > channel.gamma && longer.lambda > channel.lambda);
  assert.ok(longer.averageGateFidelity < channel.averageGateFidelity, 'and a worse channel');
  // a 1 ns gate on a 120 µs qubit barely does anything, which is the sanity check
  const brief = relaxationChannel(profile, 0, 1);
  assert.ok(brief.gamma < 1e-4 && brief.averageGateFidelity > 0.9999);
  assert.match(channel.model, /not a measurement of a machine/);
  assert.match(channel.reading, /are complete and the channel is completely positive/);
  // and a profile the physics refuses never produces a channel at all
  assert.throws(() => relaxationChannel(measured({ coherence: { t1Us: [100, 1, 1], t2Us: [250, 1, 1] } }), 0, 100), /T2 cannot be more than twice T1|T2 longer than twice T1/);
});

check('one report answers for a profile: what it is, how old, and whether its channels hold', () => {
  const report = profileReport(measured(), { now });
  assert.equal(report.verdict.ok, true);
  assert.equal(report.profile.synthetic, false);
  assert.equal(report.channels.length, 3);
  assert.equal(report.everyChannelHolds, true);
  for (const c of report.channels) {
    assert.equal(c.nanoseconds, 300, 'the two-qubit gate duration, from the profile itself');
    assert.ok(c.averageGateFidelity > 0.99 && c.averageGateFidelity < 1);
  }
  const synthetic = profileReport(fromTarget(getDevice(DEVICES[0].id)), { now });
  assert.equal(synthetic.profile.synthetic, true);
  assert.equal(synthetic.everyChannelHolds, true);
  // a refused profile produces no channels at all, rather than channels nobody should use
  const refused = profileReport(measured({ calibratedAt: hoursAgo(24 * 40) }), { now });
  assert.equal(refused.verdict.ok, false);
  assert.deepEqual(refused.channels, []);
  assert.equal(refused.everyChannelHolds, true, 'vacuously, because there are none');
});

console.log(failures ? `${failures} device profile checks failed` : 'all 6 device profile checks passed');
process.exitCode = failures ? 1 : 0;
