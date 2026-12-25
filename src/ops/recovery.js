/**
 * Getting back what was lost, and withdrawing what was wrong. They are not the same emergency.
 *
 * A backup nobody has restored is a rumour, so `restore` is the tested path and `backup` exists to
 * feed it: every file goes in with the digest of its own bytes, and comes out only if the digest
 * still matches. A backup that has rotted is refused by name rather than restored into a silent
 * mixture of old and new.
 *
 * The second half matters more and is usually missing. There are two kinds of bad day:
 *
 *   The service is down.      Nobody has been misled. Restore, verify, and start again.
 *   The answers were wrong.   Everyone who read them has been misled, and restarting fixes
 *                             nothing. The artifacts have to be withdrawn by digest, the people who
 *                             took them away have to be told, and only then does anything restart.
 *
 * `RUNBOOK` keeps those apart in words, and `revoke`/`isRevoked` make the second one an operation
 * rather than an intention: a withdrawn artifact is refused by anything that checks, with the
 * reason and the date attached.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeStore, readStore } from '../store/smx.js';

const digestOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return walk(full, base);
  if (!entry.isFile()) return [];
  return [path.relative(base, full).split(path.sep).join('/')];
});

/** Everything under `dir`, into one file, each piece named by its own digest. */
export function backup(dir, to, { name = path.basename(dir), note = '' } = {}) {
  if (!fs.existsSync(dir)) throw new Error(`there is nothing at ${dir} to back up`);
  const files = walk(dir).sort();
  if (!files.length) throw new Error(`${dir} is empty: a backup of nothing would restore nothing, and that is worth saying out loud`);
  const index = files.map((relative) => {
    const bytes = fs.readFileSync(path.join(dir, relative));
    return { relative, bytes, digest: digestOf(bytes), size: bytes.length };
  });
  const written = writeStore(to, {
    name, note,
    chunks: [
      { role: 'index', json: { files: index.map(({ relative, digest, size }) => ({ relative, digest, size })), takenAt: new Date().toISOString(), from: dir } },
      ...index.map((f) => ({ role: `file:${f.relative}`, bytes: f.bytes })),
    ],
  });
  return {
    file: to, digest: written.digest, files: index.length,
    bytes: index.reduce((n, f) => n + f.size, 0),
    stored: written.bytes,
    reading: `${index.length} file(s), ${written.bytes} bytes on disk, each named by the digest of its own contents. A backup is a rumour until it has been restored: run restore() against it.`,
  };
}

/** Put it back, checking every digest on the way. Nothing is written if anything fails to match. */
export function restore(file, into, { overwrite = false } = {}) {
  const store = readStore(file);
  const index = store.jsonOf('index');
  const problems = [];
  const taken = [];
  for (const entry of index.files) {
    try {
      const bytes = store.bytesOf(`file:${entry.relative}`);
      const found = digestOf(bytes);
      if (found !== entry.digest) problems.push(`${entry.relative}: the bytes do not match the digest recorded for them`);
      else taken.push({ ...entry, bytes });
    } catch (e) { problems.push(`${entry.relative}: ${e.message}`); }
  }
  if (problems.length) {
    return { ok: false, restored: 0, problems, reading: `Nothing was restored. ${problems.length} of ${index.files.length} file(s) did not match what was recorded: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? '…' : ''}` };
  }
  const clashes = taken.filter((f) => fs.existsSync(path.join(into, f.relative)));
  if (clashes.length && !overwrite) {
    return { ok: false, restored: 0, problems: [`${clashes.length} file(s) are already there`], reading: `Nothing was restored: ${clashes.length} file(s) already exist at ${into}. Restore into an empty place, or say overwrite.` };
  }
  for (const f of taken) {
    const target = path.join(into, f.relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.bytes);
  }
  return {
    ok: true, restored: taken.length, problems: [],
    takenAt: index.takenAt, from: index.from,
    reading: `${taken.length} file(s) restored to ${into}; every one matched the digest it was filed under. The backup was taken at ${index.takenAt}.`,
  };
}

/** Is what was restored the same as what was backed up? Compared file by file, not by count. */
export function compare(dir, file) {
  const store = readStore(file);
  const index = store.jsonOf('index');
  const here = new Set(walk(dir));
  const differences = [];
  for (const entry of index.files) {
    if (!here.has(entry.relative)) { differences.push(`${entry.relative} is in the backup and not on disk`); continue; }
    here.delete(entry.relative);
    const found = digestOf(fs.readFileSync(path.join(dir, entry.relative)));
    if (found !== entry.digest) differences.push(`${entry.relative} differs from the backup`);
  }
  for (const extra of here) differences.push(`${extra} is on disk and not in the backup`);
  return { same: differences.length === 0, differences, checked: index.files.length, reading: differences.length ? `${differences.length} difference(s): ${differences.slice(0, 3).join('; ')}` : `All ${index.files.length} file(s) are byte for byte what was backed up.` };
}

/** Withdraw artifacts by digest, with a reason and a name. This is the wrong-science path. */
export function createRevocations(file) {
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { revoked: [] });
  const save = (state) => {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(`${file}.part`, JSON.stringify(state, null, 2) + '\n');
    fs.renameSync(`${file}.part`, file);
  };
  return {
    revoke({ digests, why, by, affects = [] }) {
      if (!Array.isArray(digests) || !digests.length) throw new Error('withdrawing nothing is not an action: name the artifacts by digest');
      if (!why || why.length < 10) throw new Error('a withdrawal has to say why, in a sentence someone outside this room can read');
      if (!by) throw new Error('a withdrawal is an act by someone: a name goes in the record');
      const state = load();
      const at = new Date().toISOString();
      for (const digest of digests) {
        if (!/^[a-f0-9]{16,}$/.test(digest)) throw new Error(`"${digest}" is not a digest`);
        state.revoked.push({ digest, why, by, at, affects });
      }
      save(state);
      return { revoked: digests.length, at, reading: `${digests.length} artifact(s) withdrawn by ${by}: ${why}. Anything that checks will now refuse them${affects.length ? `; ${affects.length} downstream thing(s) are named as affected` : ''}.` };
    },
    isRevoked(digest) {
      const found = load().revoked.filter((r) => r.digest === digest);
      return found.length ? { revoked: true, ...found[found.length - 1], reading: `This artifact was withdrawn by ${found[found.length - 1].by} on ${found[found.length - 1].at.slice(0, 10)}: ${found[found.length - 1].why}` } : { revoked: false, reading: 'This artifact has not been withdrawn.' };
    },
    all: () => load().revoked,
  };
}

export const RUNBOOK = `# When something goes wrong

Two different emergencies. Telling them apart is the first decision, and getting it wrong is the
expensive mistake: restarting a service that produced wrong answers hides the problem and leaves
everyone who read those answers still believing them.

## A. The service is down, and nobody has been misled

1. Say so, with a time. "We are down since 14:05" beats silence.
2. Restore the most recent backup into an empty place: \`restore(file, into)\`. It checks every
   digest; if it refuses, use the backup before it rather than forcing this one.
3. Compare the restored copy against the backup: \`compare(dir, file)\`. Count is not enough.
4. Start, run the release gate, and only then take traffic.
5. Afterwards: how long was the gap between the last backup and the failure, and is that acceptable?

## B. The answers were wrong

Restarting fixes nothing here. The work is withdrawal and notification, in that order.

1. Stop producing more of it. Turn off the function, not the whole service, if that is enough.
2. Find every artifact that came from it, by digest: results, reports, exported spreadsheets,
   anything a recipe token points at.
3. Withdraw them: \`revoke({ digests, why, by })\`. Everything that checks will refuse them from
   that moment, with the reason attached.
4. Tell the people who took them away. A withdrawal nobody is told about is a filing exercise.
5. Say what was wrong, in a sentence, in the record: the wrong number, the wrong unit, the wrong
   assumption. Not "an issue was identified".
6. Only then fix the code, add the check that would have caught it, and restart.

## What a restore does not cover

A backup holds what was on disk. It does not hold what was in flight, what another service has
already been told, or what somebody has already downloaded. Those are the parts of an incident that
have to be handled by telling people.`;
