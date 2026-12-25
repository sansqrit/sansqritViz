/**
 * tests/offline_guard.mjs — load this with `node --import ./tests/offline_guard.mjs <script>` and the
 * process can no longer reach the network. Any attempt throws and is printed, so a test that claims
 * "this runs offline" is checked rather than asserted.
 *
 * It covers what this project could possibly use: fetch, http/https requests, raw sockets and DNS.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dns from 'node:dns';

const attempts = [];
const refuse = (what) => (...args) => {
  const where = args.map((a) => (typeof a === 'string' ? a : a && a.host ? a.host : a && a.hostname ? a.hostname : '')).filter(Boolean).join(' ');
  attempts.push(`${what} ${where}`.trim());
  throw new Error(`offline guard: this process tried to use the network (${what}${where ? ` → ${where}` : ''})`);
};

globalThis.fetch = refuse('fetch');
http.request = refuse('http.request');
http.get = refuse('http.get');
https.request = refuse('https.request');
https.get = refuse('https.get');
net.connect = refuse('net.connect');
net.createConnection = refuse('net.createConnection');
tls.connect = refuse('tls.connect');
dns.lookup = refuse('dns.lookup');
dns.promises.lookup = refuse('dns.promises.lookup');

process.on('exit', () => {
  if (attempts.length) process.stdout.write(`OFFLINE GUARD: ${attempts.length} network attempt(s): ${attempts.join('; ')}\n`);
  else process.stdout.write('OFFLINE GUARD: no network was used.\n');
});
