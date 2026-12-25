// Text nobody wrote for a machine: every uncertainty is flagged, and no typed rows come out until
// a person has confirmed the schema.
import assert from 'node:assert/strict';
import { readUnstructured, proposeSchema, confirmSchema, toRows, numberReadings } from '../src/data/extract.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const notes = [
  'Order no. A-4471 shipped 2026-03-04 to pat@example.com, total $1,234.56, 3 units, 12% off',
  'Order no. A-4472 shipped 2026-03-05 to sam@example.com, total $980.10, 2 units, 5% off',
  'Order no. A-4473 shipped 03/04/2026 to lee@example.com, total $1,004.00, 1 unit, 7% off',
];

check('what was found, where it was found, and how sure that is', () => {
  const read = readUnstructured(notes[0]);
  const by = (name) => read.fields.find((f) => f.field === name);
  assert.equal(by('email').value, 'pat@example.com');
  assert.equal(by('email').confidence, 0.98);
  assert.equal(by('isoDate').value, '2026-03-04');
  assert.equal(by('money').currency, '$');
  assert.equal(by('percent').value, 0.12);
  assert.equal(by('identifier').value, 'A-4471');
  assert.equal(by('quantity').value, 3);
  // every field says what matched and where, so a person can check it against the text
  for (const f of read.fields) {
    assert.equal(read.text.slice(f.at, f.at + f.matched.length), f.matched, `${f.field} points at its own text`);
    assert.ok(f.because.length > 10, `${f.field} says why it matched`);
  }
  // a labelled number whose label does not say what it identifies is a weak match, and says so
  assert.ok(by('identifier').confidence < 0.7);
  assert.match(by('identifier').because, /does not say what kind of thing/);
  assert.equal(read.needsReview, true, 'because of the weak ones');
  assert.match(read.reading, /field\(s\) found/);
  assert.match(readUnstructured('nothing here').reading, /Nothing recognisable/);
});

check('a date with two readings keeps both, and is never quietly picked', () => {
  const read = readUnstructured('shipped 03/04/2026');
  const date = read.fields.find((f) => f.field === 'slashDate');
  assert.equal(date.readings.length, 2);
  assert.deepEqual(date.readings.map((r) => r.value).sort(), ['2026-03-04', '2026-04-03']);
  assert.deepEqual(date.readings.map((r) => r.reading), ['month first', 'day first']);
  assert.ok(date.confidence <= 0.45, 'two readings means low confidence, by construction');
  assert.equal(read.needsReview, true);
  // 13/04 can only be read one way, and then it is not uncertain
  const unambiguous = readUnstructured('shipped 13/04/2026').fields.find((f) => f.field === 'slashDate');
  assert.equal(unambiguous.readings.length, 1);
  assert.equal(unambiguous.readings[0].value, '2026-04-13');
});

check('a number written for one continent is read for both, or flagged', () => {
  assert.deepEqual(numberReadings('1.234,56'), [{ value: 1234.56, reading: '. groups, , is the decimal point' }]);
  assert.deepEqual(numberReadings('1,234.56'), [{ value: 1234.56, reading: ', groups, . is the decimal point' }]);
  assert.equal(numberReadings('1234').length, 1);
  assert.equal(numberReadings('12.5')[0].value, 12.5);
  // "1,234" is the real problem: a thousands group, or three decimals, and the text does not say
  const both = numberReadings('1,234');
  assert.equal(both.length, 2);
  assert.deepEqual(both.map((r) => r.value), [1234, 1.234]);
  assert.equal(numberReadings('1.234.567')[0].value, 1234567);
});

check('a proposal is a proposal: it carries the questions that have to be answered', () => {
  const proposal = proposeSchema(notes);
  assert.equal(proposal.confirmed, false);
  assert.equal(proposal.samples, 3);
  const names = proposal.fields.map((f) => f.field);
  for (const want of ['email', 'money', 'percent', 'identifier', 'quantity']) assert.ok(names.includes(want), `${want} was proposed`);
  const email = proposal.fields.find((f) => f.field === 'email');
  assert.equal(email.inEvery, true);
  assert.equal(email.confidence, 1);
  // the iso date is in two of three notes and the slashed one in the third: both get a question
  const iso = proposal.fields.find((f) => f.field === 'isoDate');
  assert.equal(iso.seen, 2);
  assert.equal(iso.inEvery, false);
  assert.ok(proposal.questions.some((q) => q.includes('"isoDate" appears in 2 of 3')));
  assert.ok(proposal.questions.some((q) => q.includes('"slashDate"') && q.includes('more than one reading')));
  assert.match(proposal.reading, /A proposal, not a schema/);
});

check('no rows without a confirmed schema, and no confirmation with a question left open', () => {
  const proposal = proposeSchema(notes);
  assert.throws(() => toRows(notes, proposal), /no rows without a confirmed schema/);
  assert.throws(() => toRows(notes, { confirmed: 'yes' }), /no rows without a confirmed schema/);
  assert.throws(() => confirmSchema(proposal, { keep: ['slashDate'] }), /did not say which to take: slashDate/);
  assert.throws(() => confirmSchema(proposal, { keep: ['nothing-like-this'] }), /no fields extracts nothing/);
  assert.throws(() => confirmSchema({ confirmed: true }), /takes a proposal from proposeSchema/);

  const schema = confirmSchema(proposal, { keep: ['email', 'money', 'quantity', 'slashDate'], answers: { slashDate: 'day first' }, by: 'the test', at: '2026-12-24T00:00:00Z' });
  assert.equal(schema.confirmed, true);
  assert.equal(schema.by, 'the test');
  assert.equal(schema.fields.find((f) => f.field === 'slashDate').reading, 'day first');
  assert.equal(schema.fields.find((f) => f.field === 'email').optional, false);
  assert.match(schema.reading, /Confirmed by the test at 2026-12-24/);

  const out = toRows(notes, schema);
  assert.equal(out.rows.length, 3);
  assert.equal(out.rows[0].email, 'pat@example.com');
  assert.equal(out.rows[2].slashDate, '2026-04-03', 'read day-first, as confirmed');
  assert.equal(out.rows[0].slashDate, null, 'the first note has no slashed date, and that field is optional');
  // rows that needed a decision say so, with the reason, rather than looking clean
  assert.ok(out.needingReview >= 1, out.reading);
  assert.ok(out.rows[2]._notes.some((n) => n.includes('read as day first')));
  // a field the schema says is not optional, missing from a note, is a flagged row rather than a blank
  const strict = { ...schema, fields: schema.fields.map((f) => (f.field === 'slashDate' ? { ...f, optional: false } : f)) };
  const tight = toRows(notes, strict);
  assert.equal(tight.rows[0]._needsReview, true);
  assert.ok(tight.rows[0]._notes.some((n) => n.includes('slashDate') && n.includes('not optional')));
  assert.match(out.reading, /need a person to look at them/);

  // and without the reading confirmed, the value is withheld rather than guessed
  const loose = confirmSchema(proposeSchema([notes[2]]), { keep: ['email', 'slashDate'], answers: { slashDate: 'month first' } });
  assert.equal(toRows([notes[2]], loose).rows[0].slashDate, '2026-03-04');
  const noAnswer = { ...loose, fields: loose.fields.map((f) => (f.field === 'slashDate' ? { ...f, reading: null } : f)) };
  const withheld = toRows([notes[2]], noAnswer);
  assert.equal(withheld.rows[0].slashDate, null);
  assert.ok(withheld.rows[0]._notes.some((n) => n.includes('none was confirmed')));
});

console.log(failures ? `${failures} extraction checks failed` : 'all 5 extraction checks passed');
process.exitCode = failures ? 1 : 0;
