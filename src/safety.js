/**
 * What this refuses to open.
 *
 * Two kinds of input arrive from outside: an address someone asks the server to fetch, and a file
 * someone hands it. Both can be hostile, and in ways that are easy to miss:
 *
 *   an address   can point back inside the network the server sits in (a cloud metadata service, a
 *                database on localhost, a printer), carry credentials in it, or use a scheme that is
 *                not a network fetch at all (file:, gopher:, data:).
 *   a file       can carry a path that escapes the folder it is unpacked into, a cell that a
 *                spreadsheet will run as a formula, nesting deep enough to exhaust the parser, a NUL
 *                byte in a name, or a declared size that does not match its contents.
 *
 * Each check returns the same shape: { ok, reasons[], details }. Nothing here guesses: a reason says
 * what was found and where, so a refusal can be argued with. None of these checks open a network
 * connection or write a file — they read the address or the bytes you already have.
 *
 * This is a list of things known to go wrong, not a proof that what passes is safe.
 */

/** Addresses that are never a remote fetch, whatever follows them. */
const BAD_SCHEMES = ['file', 'gopher', 'data', 'javascript', 'blob', 'ws', 'wss', 'ftp', 'jar', 'view-source'];
const ALLOWED_SCHEMES = ['http', 'https'];

/** Address blocks that live inside a network rather than on the public internet (RFC 1918 and friends). */
const PRIVATE_V4 = [
  { name: 'this host', test: (p) => p[0] === 127 },
  { name: 'this network', test: (p) => p[0] === 0 },
  { name: 'a private network (10.x)', test: (p) => p[0] === 10 },
  { name: 'a private network (172.16–31.x)', test: (p) => p[0] === 172 && p[1] >= 16 && p[1] <= 31 },
  { name: 'a private network (192.168.x)', test: (p) => p[0] === 192 && p[1] === 168 },
  { name: 'a link-local address, which is where cloud metadata services sit', test: (p) => p[0] === 169 && p[1] === 254 },
  { name: 'a carrier-grade NAT range', test: (p) => p[0] === 100 && p[1] >= 64 && p[1] <= 127 },
  { name: 'a benchmarking range', test: (p) => p[0] === 198 && (p[1] === 18 || p[1] === 19) },
  { name: 'a multicast address', test: (p) => p[0] >= 224 && p[0] <= 239 },
  { name: 'a reserved address', test: (p) => p[0] >= 240 },
];

const LOCAL_NAMES = ['localhost', 'localhost.localdomain', 'ip6-localhost', 'metadata', 'metadata.google.internal', 'instance-data'];

function ipv4Parts(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : null;
}

/**
 * Check an address the server has been asked to fetch.
 * `allowPrivate` is for a deployment that really does read from inside its own network: it must be
 * switched on deliberately, and the answer still says the address is private.
 */
export function checkUrl(input, { allowPrivate = false, allowedHosts = null, maxLength = 2048 } = {}) {
  const reasons = [];
  const details = { input: typeof input === 'string' ? input.slice(0, 200) : String(input) };
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reasons: ['no address was given'], details };
  if (input.length > maxLength) reasons.push(`the address is ${input.length} characters, over the ${maxLength} this accepts`);
  if (/[\u0000-\u001f\u007f]/.test(input)) reasons.push('the address contains a control character');

  let url;
  try { url = new URL(input); } catch { return { ok: false, reasons: ['that is not an address this can parse'], details }; }
  const scheme = url.protocol.replace(':', '').toLowerCase();
  details.scheme = scheme;
  details.host = url.hostname;
  details.port = url.port || (scheme === 'https' ? '443' : '80');

  if (BAD_SCHEMES.includes(scheme)) reasons.push(`"${scheme}:" is not a remote fetch, so it is never followed here`);
  else if (!ALLOWED_SCHEMES.includes(scheme)) reasons.push(`"${scheme}:" is not one of the schemes this follows (${ALLOWED_SCHEMES.join(', ')})`);

  if (url.username || url.password) reasons.push('the address carries a user name or password in it; send credentials in a header instead');

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (LOCAL_NAMES.includes(host) || host.endsWith('.localhost') || host.endsWith('.internal')) {
    details.private = true;
    if (!allowPrivate) reasons.push(`"${host}" is this machine or its own network`);
  }
  const parts = ipv4Parts(host);
  if (parts) {
    const hit = PRIVATE_V4.find((b) => b.test(parts));
    if (hit) {
      details.private = true;
      details.private_because = hit.name;
      if (!allowPrivate) reasons.push(`${host} is ${hit.name}`);
    }
  }
  if (host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    details.private = true;
    if (!allowPrivate) reasons.push(`${host} is an address inside this network`);
  }
  // 0x7f.0.0.1, 2130706433 and 017700000001 are all 127.0.0.1 written to slip past a string check
  if (/^(0x[0-9a-f]+|\d{8,})$/i.test(host)) reasons.push(`"${host}" is an address written as one number, which hides what it points at; give it as four parts`);

  if (allowedHosts && !allowedHosts.some((h) => host === h.toLowerCase() || host.endsWith('.' + h.toLowerCase()))) {
    reasons.push(`"${host}" is not one of the hosts this deployment allows`);
  }

  return { ok: reasons.length === 0, reasons, details };
}

/** A path inside an archive or upload that would land outside the folder it belongs in. */
export function checkPath(name, { allowAbsolute = false } = {}) {
  const reasons = [];
  const details = { name: String(name).slice(0, 300) };
  const path = String(name);
  if (!path) return { ok: false, reasons: ['no path was given'], details };
  if (path.includes('\0')) reasons.push('the path contains a NUL byte, which truncates it for anything written in C');
  if (/[\u0000-\u001f]/.test(path)) reasons.push('the path contains a control character');
  const normalised = path.replace(/\\/g, '/');
  if (!allowAbsolute && (normalised.startsWith('/') || /^[a-zA-Z]:\//.test(normalised))) reasons.push('the path is absolute, so it would not stay inside the folder it is being written to');
  if (/^\\\\/.test(path)) reasons.push('the path points at a network share');
  const segments = normalised.split('/');
  if (segments.includes('..')) reasons.push('the path climbs out of its folder with ".."');
  if (segments.some((s) => /^\.{3,}$/.test(s))) reasons.push('the path has a segment of only dots');
  if (/%2e%2e|%2f|%5c/i.test(path)) reasons.push('the path hides a separator or ".." behind percent-encoding');
  if (segments.some((s) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s))) reasons.push('the path names a device, which Windows treats as a device and not a file');
  if (path.length > 1024) reasons.push(`the path is ${path.length} characters long`);
  if (segments.some((s) => s.endsWith(' ') || s.endsWith('.'))) reasons.push('a path segment ends in a space or a dot, which Windows silently strips, so two files can collide');
  details.segments = segments.length;
  return { ok: reasons.length === 0, reasons, details };
}

/** A cell a spreadsheet would run rather than show. */
export function checkCell(value) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  // a leading tab or carriage return is itself the problem, so look at the raw first character for
  // those, and at the first non-space character for the formula signs
  const raw = text[0];
  const first = raw === '\t' || raw === '\r' ? raw : text.replace(/^[ ]+/, '')[0];
  const dangerous = ['=', '+', '-', '@', '\t', '\r'].includes(first);
  const looksLikeNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text.trim());
  const ok = !dangerous || looksLikeNumber;
  return {
    ok,
    reasons: ok ? [] : [`the cell starts with "${first === '\t' ? '\\t' : first === '\r' ? '\\r' : first}", which a spreadsheet runs as a formula rather than showing`],
    safe_form: ok ? text : "'" + text,
  };
}

/** The whole of a delimited file: the cells a spreadsheet would run, and the shape of the rows. */
export function checkCsv(text, { maxBytes = 64 * 1024 * 1024, maxCells = 200000 } = {}) {
  const reasons = [];
  const details = { bytes: Buffer.byteLength(text, 'utf8') };
  if (details.bytes > maxBytes) reasons.push(`the file is ${details.bytes} bytes, over the ${maxBytes} this reads`);
  if (text.includes('\0')) reasons.push('the file contains a NUL byte, so it is not the text it claims to be');
  const lines = text.split(/\r?\n/).filter((l) => l.length);
  const formulas = [];
  let cells = 0;
  for (let i = 0; i < lines.length && cells < maxCells; i += 1) {
    const row = lines[i].split(',');
    for (let j = 0; j < row.length; j += 1) {
      cells += 1;
      const cell = row[j].replace(/^"|"$/g, '');
      if (!checkCell(cell).ok) formulas.push({ row: i + 1, column: j + 1, starts_with: cell.trimStart()[0], text: cell.slice(0, 60) });
    }
  }
  details.rows = lines.length;
  details.cells_looked_at = cells;
  details.formula_cells = formulas.slice(0, 20);
  if (formulas.length) reasons.push(`${formulas.length} cell${formulas.length === 1 ? '' : 's'} would be run as a formula by a spreadsheet; the first is row ${formulas[0].row}, column ${formulas[0].column}`);
  const widths = new Set(lines.slice(0, 200).map((l) => l.split(',').length));
  if (widths.size > 1) details.row_widths = [...widths].sort((a, b) => a - b);
  return { ok: reasons.length === 0, reasons, details };
}

/** JSON deep or wide enough to exhaust a parser, and JSON that is not what it says it is. */
export function checkJson(text, { maxBytes = 32 * 1024 * 1024, maxDepth = 64, maxKeys = 100000 } = {}) {
  const reasons = [];
  const bytes = Buffer.byteLength(text, 'utf8');
  const details = { bytes };
  if (bytes > maxBytes) reasons.push(`the document is ${bytes} bytes, over the ${maxBytes} this reads`);
  // depth from the brackets, before parsing: a parser can blow the stack on the way in
  let depth = 0; let worst = 0; let inString = false; let escaped = false;
  for (const ch of text) {
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && inString) { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{' || ch === '[') { depth += 1; worst = Math.max(worst, depth); }
    else if (ch === '}' || ch === ']') depth -= 1;
  }
  details.depth = worst;
  if (worst > maxDepth) reasons.push(`the document nests ${worst} deep, over the ${maxDepth} this reads`);
  if (depth !== 0) reasons.push('the brackets in the document do not balance');
  if (reasons.length) return { ok: false, reasons, details };
  let value;
  try { value = JSON.parse(text); } catch (e) { return { ok: false, reasons: ['the document is not JSON: ' + e.message], details }; }
  let keys = 0;
  const walk = (v) => {
    if (keys > maxKeys || v === null || typeof v !== 'object') return;
    for (const k of Object.keys(v)) {
      keys += 1;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') reasons.push(`the document carries a "${k}" key, which is how a parser is tricked into changing an object it should not`);
      walk(v[k]);
    }
  };
  walk(value);
  details.keys = keys;
  if (keys > maxKeys) reasons.push(`the document holds more than ${maxKeys} keys`);
  return { ok: reasons.length === 0, reasons, details, value: reasons.length ? undefined : value };
}

/** Everything about one incoming file: its name, its declared size, and its contents by kind. */
export function checkUpload({ name, bytes, declaredBytes, kind } = {}) {
  const reasons = [];
  const details = {};
  const path = checkPath(name || '');
  if (!path.ok) reasons.push(...path.reasons);
  details.path = path.details;

  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : typeof bytes === 'string' ? bytes : '';
  const size = Buffer.isBuffer(bytes) ? bytes.length : Buffer.byteLength(text, 'utf8');
  details.bytes = size;
  if (declaredBytes !== undefined && Number(declaredBytes) !== size) {
    reasons.push(`the file says it is ${declaredBytes} bytes and it is ${size}`);
  }
  const extension = (String(name || '').match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  details.extension = extension;
  const as = kind || (extension === 'csv' || extension === 'tsv' ? 'csv' : extension === 'json' ? 'json' : 'bytes');
  details.read_as = as;
  if (as === 'csv') {
    const r = checkCsv(text);
    if (!r.ok) reasons.push(...r.reasons);
    details.csv = r.details;
  } else if (as === 'json') {
    const r = checkJson(text);
    if (!r.ok) reasons.push(...r.reasons);
    details.json = r.details;
  }
  // a file that claims to be text but is not
  if ((as === 'csv' || as === 'json') && /[\u0000]/.test(text)) reasons.push('the file is read as text but holds a NUL byte');
  return { ok: reasons.length === 0, reasons, details };
}

/** Every entry of an archive before anything is written. */
export function checkArchive(entries, { maxEntries = 10000, maxTotalBytes = 1024 * 1024 * 1024, maxRatio = 200 } = {}) {
  const reasons = [];
  const bad = [];
  let total = 0; let packed = 0;
  for (const e of entries || []) {
    const p = checkPath(e.name || '');
    if (!p.ok) bad.push({ name: String(e.name).slice(0, 120), reasons: p.reasons });
    total += Number(e.size || 0);
    packed += Number(e.compressed ?? e.size ?? 0);
    if (e.link) bad.push({ name: String(e.name).slice(0, 120), reasons: ['the entry is a link, which can point anywhere once unpacked'] });
  }
  const count = (entries || []).length;
  if (count > maxEntries) reasons.push(`the archive holds ${count} entries, over the ${maxEntries} this unpacks`);
  if (total > maxTotalBytes) reasons.push(`the archive unpacks to ${total} bytes, over the ${maxTotalBytes} this allows`);
  const ratio = packed > 0 ? total / packed : 0;
  if (ratio > maxRatio) reasons.push(`the archive unpacks to ${ratio.toFixed(0)} times its packed size, which is how a small file fills a disk`);
  if (bad.length) reasons.push(`${bad.length} entr${bad.length === 1 ? 'y' : 'ies'} would be written outside the folder, or are links: the first is "${bad[0].name}"`);
  return { ok: reasons.length === 0, reasons, details: { entries: count, unpacked_bytes: total, packed_bytes: packed, ratio, refused_entries: bad.slice(0, 20) } };
}

export const CHECKS = ['checkUrl', 'checkPath', 'checkCell', 'checkCsv', 'checkJson', 'checkUpload', 'checkArchive'];
