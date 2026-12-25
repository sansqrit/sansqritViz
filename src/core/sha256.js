/**
 * src/core/sha256.js — small synchronous pure-JS SHA-256 (FIPS 180-4).
 *
 * Web Crypto's digest is asynchronous and Node's `crypto` is a built-in, so the
 * core (which must be synchronous, dependency-free and isomorphic) carries its
 * own implementation. It is used for content addressing and integrity checks
 * (plan fingerprints, SQR1 / SQCSR1 chunk and root digests). A digest detects
 * accidental corruption; it is not an authentication mechanism.
 *
 * Isomorphic: runs in the browser and in Node.
 */

const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** Lower-case hex string of a byte array. */
export function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += HEX[bytes[i]];
  return out;
}

/** Bytes of a hex string (throws on odd length or a non-hex character). */
export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 || /[^0-9a-fA-F]/.test(hex)) throw new Error('fromHex: not a hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(2 * i, 2), 16);
  return out;
}

/** UTF-8 bytes of a string (no dependency on TextEncoder). */
export function utf8(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

/**
 * Incremental SHA-256. `update()` accepts a Uint8Array or a string (hashed as
 * UTF-8) and returns `this`; `digest()` returns 32 bytes; `hex()` the hex form.
 * A hasher must not be updated after it has been finalised.
 */
export class Sha256 {
  constructor() {
    this.h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    this.block = new Uint8Array(64);
    this.fill = 0;        // bytes currently buffered in `block`
    this.length = 0;      // total message length in bytes
    this.w = new Int32Array(64);
    this.done = false;
  }

  update(data) {
    if (this.done) throw new Error('Sha256: update after digest');
    const bytes = typeof data === 'string' ? utf8(data) : data;
    if (!(bytes instanceof Uint8Array)) throw new Error('Sha256: expected a Uint8Array or a string');
    let pos = 0;
    const n = bytes.length;
    this.length += n;
    if (this.fill) {
      while (pos < n && this.fill < 64) this.block[this.fill++] = bytes[pos++];
      if (this.fill < 64) return this;
      this.compress(this.block, 0);
      this.fill = 0;
    }
    for (; pos + 64 <= n; pos += 64) this.compress(bytes, pos);
    while (pos < n) this.block[this.fill++] = bytes[pos++];
    return this;
  }

  compress(p, off) {
    const w = this.w, h = this.h;
    for (let i = 0; i < 16; i++, off += 4) w[i] = (p[off] << 24) | (p[off + 1] << 16) | (p[off + 2] << 8) | p[off + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }

  digest() {
    if (!this.done) {
      const bitsHi = Math.floor(this.length / 0x20000000), bitsLo = (this.length << 3) >>> 0;
      const b = this.block;
      b[this.fill++] = 0x80;
      if (this.fill > 56) { while (this.fill < 64) b[this.fill++] = 0; this.compress(b, 0); this.fill = 0; }
      while (this.fill < 56) b[this.fill++] = 0;
      b[56] = bitsHi >>> 24; b[57] = (bitsHi >>> 16) & 255; b[58] = (bitsHi >>> 8) & 255; b[59] = bitsHi & 255;
      b[60] = bitsLo >>> 24; b[61] = (bitsLo >>> 16) & 255; b[62] = (bitsLo >>> 8) & 255; b[63] = bitsLo & 255;
      this.compress(b, 0);
      this.done = true;
    }
    const out = new Uint8Array(32);
    for (let i = 0; i < 8; i++) {
      const v = this.h[i];
      out[4 * i] = v >>> 24; out[4 * i + 1] = (v >>> 16) & 255; out[4 * i + 2] = (v >>> 8) & 255; out[4 * i + 3] = v & 255;
    }
    return out;
  }

  hex() { return toHex(this.digest()); }
}

/** SHA-256 of a Uint8Array (or of a string's UTF-8 bytes) as 32 raw bytes. */
export function sha256Bytes(data) { return new Sha256().update(data).digest(); }

/** SHA-256 of a Uint8Array (or of a string's UTF-8 bytes) as a lower-case hex string. */
export function sha256(data) { return toHex(sha256Bytes(data)); }
