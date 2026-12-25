/**
 * Pulling fields out of text nobody wrote for a machine.
 *
 * Extraction is the step where a data tool is most tempted to lie. A date like 03/04/2026 has two
 * readings and no text anywhere says which; "1,234.56" and "1.234,56" are the same number written
 * by two continents; "ID 4471" might be an order, an invoice or a seat. Picking one and moving on
 * produces a table that looks clean and is wrong in a way nobody can see downstream.
 *
 * So nothing here guesses silently. Every field comes back with what matched, how sure that is and
 * why; anything with more than one reading carries all of them and is marked as needing review; and
 * no typed rows come out at all until a person has confirmed the schema. The confirmation is a real
 * gate, not a banner: `toRows` refuses without it.
 */

const PATTERNS = [
  {
    field: 'email', type: 'string', confidence: 0.98,
    because: 'an address in the usual form',
    re: /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/g,
    read: (m) => m[0].toLowerCase(),
  },
  {
    field: 'isoDate', type: 'date', confidence: 0.97,
    because: 'a date written the one way that cannot be read two ways',
    re: /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    read: (m) => `${m[1]}-${m[2]}-${m[3]}`,
  },
  {
    field: 'slashDate', type: 'date', confidence: 0.45,
    because: 'a slashed date, which has two readings',
    re: /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g,
    read: (m) => `${m[1]}/${m[2]}/${m[3]}`,
    alternatives: (m) => {
      const [, a, b, y] = m;
      const pad = (n) => String(n).padStart(2, '0');
      const readings = [];
      if (+a <= 12) readings.push({ value: `${y}-${pad(a)}-${pad(b)}`, reading: 'month first' });
      if (+b <= 12) readings.push({ value: `${y}-${pad(b)}-${pad(a)}`, reading: 'day first' });
      return readings;
    },
  },
  {
    field: 'money', type: 'number', confidence: 0.9,
    because: 'a number with a currency symbol beside it',
    re: /(?:([$£€])\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(USD|EUR|GBP|INR))/g,
    read: (m) => (m[2] || m[3]),
    extra: (m) => ({ currency: m[1] || m[4] }),
    alternatives: (m) => {
      const raw = m[2] || m[3];
      const readings = numberReadings(raw);
      return readings.length > 1 ? readings : [];
    },
  },
  {
    field: 'percent', type: 'number', confidence: 0.93,
    because: 'a number with a per-cent sign',
    re: /\b(\d+(?:\.\d+)?)\s?%/g,
    read: (m) => Number(m[1]) / 100,
  },
  {
    field: 'identifier', type: 'string', confidence: 0.5,
    because: 'a labelled number, but the label does not say what kind of thing it identifies',
    // the capture has to contain a digit, or "Order no." matches with "no" as the identifier
    re: /\b(?:id|no|number|ref|ticket|order|invoice)\b[.: #]+((?=[A-Za-z0-9-]*\d)[A-Za-z0-9-]{2,})\b/gi,
    read: (m) => m[1],
  },
  {
    field: 'quantity', type: 'number', confidence: 0.6,
    because: 'a bare number, which could be a quantity or could be anything',
    re: /\b(\d+)\s?(?:x|units?|pcs?|items?)\b/gi,
    read: (m) => Number(m[1]),
  },
];

/** The ways "1,234.56" can be read. Two separators mean one reading; one means two. */
export function numberReadings(raw) {
  const text = String(raw).trim();
  const dots = (text.match(/\./g) || []).length;
  const commas = (text.match(/,/g) || []).length;
  if (dots && commas) {
    // whichever comes last is the decimal point: 1.234,56 and 1,234.56
    const decimal = text.lastIndexOf('.') > text.lastIndexOf(',') ? '.' : ',';
    const grouping = decimal === '.' ? ',' : '.';
    return [{ value: Number(text.split(grouping).join('').replace(decimal, '.')), reading: `${grouping} groups, ${decimal} is the decimal point` }];
  }
  const sep = dots ? '.' : (commas ? ',' : null);
  if (!sep) return [{ value: Number(text), reading: 'a plain number' }];
  const parts = text.split(sep);
  const tail = parts[parts.length - 1];
  const asDecimal = Number(text.replace(sep, '.'));
  const asGrouping = Number(parts.join(''));
  if (parts.length > 2) return [{ value: asGrouping, reading: `${sep} groups the thousands` }];
  if (tail.length === 3) {
    // 1,234 — a thousands group or three decimal places, and nothing in the text decides
    return [
      { value: asGrouping, reading: `${sep} groups the thousands` },
      { value: asDecimal, reading: `${sep} is the decimal point` },
    ];
  }
  return [{ value: asDecimal, reading: `${sep} is the decimal point` }];
}

/**
 * Read one piece of text. Returns every field found, each with what matched, where, how sure and
 * why — and `readings` whenever there is more than one way to take it.
 */
export function readUnstructured(text, { only } = {}) {
  const found = [];
  for (const pattern of PATTERNS) {
    if (only && !only.includes(pattern.field)) continue;
    const re = new RegExp(pattern.re.source, pattern.re.flags);
    let m;
    while ((m = re.exec(String(text))) !== null) {
      if (!m[0]) { re.lastIndex += 1; continue; }
      const readings = pattern.alternatives ? pattern.alternatives(m) : [];
      found.push({
        field: pattern.field,
        type: pattern.type,
        matched: m[0],
        at: m.index,
        value: pattern.read(m),
        readings,
        confidence: readings.length > 1 ? Math.min(pattern.confidence, 0.45) : pattern.confidence,
        because: pattern.because,
        ...(pattern.extra ? pattern.extra(m) : {}),
      });
    }
  }
  found.sort((a, b) => a.at - b.at);
  const uncertain = found.filter((f) => f.readings.length > 1 || f.confidence < 0.7);
  return {
    text: String(text),
    fields: found,
    uncertain,
    needsReview: uncertain.length > 0,
    reading: found.length === 0
      ? 'Nothing recognisable was found in this text. That is an answer, not an empty row.'
      : `${found.length} field(s) found, ${uncertain.length} of them uncertain${uncertain.length ? `: ${[...new Set(uncertain.map((f) => f.field))].join(', ')}` : ''}.`,
  };
}

/**
 * Look at several pieces of text and propose a schema. It is a proposal: `confirmed` is false, and
 * everything downstream refuses to produce rows until someone has said yes to it.
 */
export function proposeSchema(texts, { only } = {}) {
  const reads = texts.map((t) => readUnstructured(t, { only }));
  const byField = new Map();
  for (const read of reads) {
    for (const f of read.fields) {
      const entry = byField.get(f.field) || { field: f.field, type: f.type, seen: 0, uncertain: 0, examples: [], because: f.because };
      entry.seen += 1;
      if (f.readings.length > 1) entry.uncertain += 1;
      if (entry.examples.length < 3) entry.examples.push(f.matched);
      byField.set(f.field, entry);
    }
  }
  const fields = [...byField.values()].map((entry) => ({
    ...entry,
    inEvery: entry.seen === texts.length,
    confidence: Number((entry.seen / texts.length * (1 - entry.uncertain / Math.max(1, entry.seen))).toFixed(3)),
  })).sort((a, b) => b.confidence - a.confidence);
  const questions = [];
  for (const f of fields) {
    if (f.uncertain) questions.push(`"${f.field}" has more than one reading in ${f.uncertain} of ${f.seen} example(s) — which one is right? (e.g. ${f.examples[0]})`);
    if (!f.inEvery) questions.push(`"${f.field}" appears in ${f.seen} of ${texts.length} example(s) — is it optional, or is it missing from the rest?`);
  }
  return {
    confirmed: false,
    fields,
    samples: texts.length,
    questions,
    reading: `A proposal, not a schema: ${fields.length} field(s) from ${texts.length} example(s), with ${questions.length} question(s) to answer before anything is extracted.`,
  };
}

/**
 * Confirm a proposal. `answers` must settle every question the proposal asked — a confirmation that
 * skips one is refused, because an unanswered question is exactly where the quiet error comes from.
 */
export function confirmSchema(proposal, { keep, answers = {}, by = 'unnamed', at = new Date().toISOString() } = {}) {
  if (!proposal || proposal.confirmed !== false) throw new Error('confirmSchema takes a proposal from proposeSchema');
  const fields = keep ? proposal.fields.filter((f) => keep.includes(f.field)) : proposal.fields.slice();
  if (!fields.length) throw new Error('a schema with no fields extracts nothing');
  const unanswered = [];
  for (const f of fields) {
    if (f.uncertain && !answers[f.field]) unanswered.push(f.field);
  }
  if (unanswered.length) throw new Error(`these fields have more than one reading and the confirmation did not say which to take: ${unanswered.join(', ')}`);
  return {
    confirmed: true, by, at,
    fields: fields.map((f) => ({ field: f.field, type: f.type, optional: !f.inEvery, reading: answers[f.field] || null })),
    reading: `Confirmed by ${by} at ${at}: ${fields.map((f) => f.field).join(', ')}.`,
  };
}

/**
 * Typed rows, but only from a confirmed schema. A row whose fields were uncertain comes back marked
 * `needsReview` with the readings kept, rather than cleaned up into something that looks certain.
 */
export function toRows(texts, schema) {
  if (!schema || schema.confirmed !== true) throw new Error('no rows without a confirmed schema: run proposeSchema, answer its questions, then confirmSchema');
  const wanted = new Map(schema.fields.map((f) => [f.field, f]));
  const rows = [];
  for (const text of texts) {
    const read = readUnstructured(text, { only: [...wanted.keys()] });
    const row = { _text: text, _needsReview: false, _notes: [] };
    for (const [name, want] of wanted) {
      const hits = read.fields.filter((f) => f.field === name);
      if (!hits.length) {
        row[name] = null;
        if (!want.optional) { row._needsReview = true; row._notes.push(`"${name}" is not optional and was not found`); }
        continue;
      }
      const hit = hits[0];
      if (hits.length > 1) { row._needsReview = true; row._notes.push(`"${name}" was found ${hits.length} times; the first one was taken`); }
      if (hit.readings.length > 1) {
        const chosen = want.reading ? hit.readings.find((r) => r.reading === want.reading) : null;
        if (chosen) { row[name] = chosen.value; row._notes.push(`"${name}" read as ${want.reading}, as confirmed`); }
        else { row[name] = null; row._needsReview = true; row._notes.push(`"${name}" has ${hit.readings.length} readings (${hit.readings.map((r) => r.reading).join(', ')}) and none was confirmed`); }
      } else {
        row[name] = hit.value;
      }
      if (hit.confidence < 0.7) { row._needsReview = true; row._notes.push(`"${name}" matched weakly: ${hit.because}`); }
    }
    rows.push(row);
  }
  const review = rows.filter((r) => r._needsReview).length;
  return {
    rows,
    needingReview: review,
    reading: review
      ? `${rows.length} row(s), ${review} of which need a person to look at them before use.`
      : `${rows.length} row(s), none of which needed review.`,
  };
}
