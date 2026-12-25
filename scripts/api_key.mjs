#!/usr/bin/env node
/**
 * Keys for the public API and the MCP server, from the command line.
 *
 *   node scripts/api_key.mjs list
 *   node scripts/api_key.mjs create "my laptop"
 *   node scripts/api_key.mjs revoke key_ab12cd34
 *
 * The same store the app's Settings page writes, so a key made here works in the browser pages too.
 * A key is shown once and kept only as a hash: if it is lost, revoke it and make another.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKeyStore } from '../src/server/api_public.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(process.env.SQV_DATA || path.join(ROOT, 'data'), 'api_keys.json');
const keys = createKeyStore(file);
const [command, ...rest] = process.argv.slice(2);

if (command === 'list' || !command) {
  const all = keys.list();
  if (!all.length) console.log(`No keys yet. Make one: node scripts/api_key.mjs create "a name"`);
  for (const k of all) console.log(`${k.id}  ${k.name.padEnd(24)} made ${k.created}  last used ${k.lastUsed || 'never'}  [${(k.scopes || []).join(' ')}]`);
  console.log(`\n${all.length} key(s) in ${file}`);
} else if (command === 'create') {
  const made = keys.create(rest.join(' ') || 'command line');
  console.log(`${made.key}\n\n${made.note}\nid ${made.id}, name "${made.name}".`);
  console.log(`Use it as: Authorization: Bearer <key>, or SQV_API_KEY for scripts/mcp_server.mjs.`);
} else if (command === 'revoke') {
  const gone = keys.remove(rest[0]);
  console.log(gone ? `Revoked ${rest[0]}. Any client holding it is now refused.` : `There is no key with id ${rest[0]}. "list" shows them.`);
} else {
  console.log('Commands: list, create "a name", revoke <id>');
  process.exitCode = 1;
}
