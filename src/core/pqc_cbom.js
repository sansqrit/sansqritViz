/**
 * src/core/pqc_cbom.js — Post-Quantum Cryptography Inventory Scanner (CBOM)
 * and interactive Module-LWE ML-KEM (NIST FIPS 203) reference lab.
 *
 * Isomorphic (browser + Node), zero dependencies.
 * NOTE: The ML-KEM lab implements genuine Module-LWE polynomial ring arithmetic
 * over Z_3329[X]/(X^N + 1) with Fujisaki-Okamoto implicit rejection for education
 * and auditing; use audited native libraries for protecting secrets in deployment.
 */

// ── 1. Cryptography Bill of Materials (CBOM) Rules ──────────────────────────
export const CRYPTO_RULES = [
  { id: 'RSA-1024', family: 'Asymmetric', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Classical + Shor', replacement: 'ML-KEM-768 (KEM) / ML-DSA-65 (Sign)', fips: 'FIPS 203 / 204', rx: /\bRSA[-_ ]?1024\b|rsa_1024|modulusLength\s*:\s*1024/gi },
  { id: 'RSA-2048', family: 'Asymmetric', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Shor (~4,096 logical qubits)', replacement: 'ML-KEM-768 + X25519 hybrid / ML-DSA-65', fips: 'FIPS 203 / 204', rx: /\bRSA[-_ ]?2048\b|rsa_2048|RSA-OAEP|RS256|BEGIN RSA PRIVATE KEY|ssh-rsa|modulusLength\s*:\s*2048/gi },
  { id: 'RSA-4096', family: 'Asymmetric', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Shor (~8,192 logical qubits)', replacement: 'ML-KEM-1024 / ML-DSA-87', fips: 'FIPS 203 / 204', rx: /\bRSA[-_ ]?4096\b|rsa_4096|modulusLength\s*:\s*4096/gi },
  { id: 'ECDSA-P256', family: 'Signature', quantumRisk: 'Critical', hndl: 'High', breakBy: 'Shor ECDLP (~2,330 logical qubits)', replacement: 'ML-DSA-65 (Dilithium3) / Hybrid ECDSA+ML-DSA', fips: 'FIPS 204', rx: /\b(?:ECDSA|ES256|secp256r1|prime256v1|P-256|ecdsa-sha2-nistp256)\b/gi },
  { id: 'ECDSA-P384', family: 'Signature', quantumRisk: 'Critical', hndl: 'High', breakBy: 'Shor ECDLP (~3,484 logical qubits)', replacement: 'ML-DSA-87 (Dilithium5)', fips: 'FIPS 204', rx: /\b(?:ES384|secp384r1|P-384|ecdsa-sha2-nistp384)\b/gi },
  { id: 'ECDH / X25519', family: 'Key Exchange', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Shor ECDLP', replacement: 'X25519MLKEM768 hybrid TLS 1.3', fips: 'FIPS 203', rx: /\b(?:ECDHE|ECDH|X25519|X448|curve25519)\b/gi },
  { id: 'Ed25519', family: 'Signature', quantumRisk: 'Critical', hndl: 'High', breakBy: 'Shor ECDLP', replacement: 'ML-DSA-65 or SLH-DSA-128f', fips: 'FIPS 204 / 205', rx: /\b(?:Ed25519|ssh-ed25519|EdDSA)\b/gi },
  { id: 'Diffie-Hellman (DH)', family: 'Key Exchange', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Shor DLP', replacement: 'ML-KEM-768 / ML-KEM-1024', fips: 'FIPS 203', rx: /\b(?:DHE-RSA|DH-2048|FFDHE2048|diffie-hellman-group\d+)\b/gi },
  { id: 'DSA', family: 'Signature', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Classical weak + Shor', replacement: 'ML-DSA-65', fips: 'FIPS 204', rx: /\b(?:ssh-dss|DSA-1024|DSA-2048)\b/gi },
  { id: 'MD5 / SHA-1', family: 'Hash', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Broken classically', replacement: 'SHA-384 or SHA3-256', fips: 'FIPS 180-4 / 202', rx: /\b(?:MD5|SHA-?1|sha1WithRSAEncryption|HMAC-SHA1)\b/gi },
  { id: '3DES / RC4', family: 'Symmetric', quantumRisk: 'Critical', hndl: 'Immediate', breakBy: 'Broken classically', replacement: 'AES-256-GCM or ChaCha20-Poly1305', fips: 'FIPS 197', rx: /\b(?:3DES|DES-EDE3|RC4|TRIPLEDES)\b/gi },
  { id: 'AES-128', family: 'Symmetric', quantumRisk: 'Medium', hndl: 'Low-Medium', breakBy: 'Grover reduces margin to ~64-bit effective', replacement: 'Upgrade to AES-256-GCM for long-lived secrets', fips: 'FIPS 197', rx: /\bAES[-_ ]?128(?:[-_ ]?(?:GCM|CBC|CTR))?\b/gi },
  { id: 'SHA-256', family: 'Hash', quantumRisk: 'Low', hndl: 'Low', breakBy: 'Grover / BHT (~128-bit preimage)', replacement: 'Acceptable now; SHA-384/SHA3-384 for CNSA 2.0', fips: 'FIPS 180-4', rx: /\bSHA[-_ ]?256\b/gi },
  { id: 'AES-256', family: 'Symmetric', quantumRisk: 'Quantum-Safe', hndl: 'None', breakBy: '128-bit post-quantum security (CNSA 2.0)', replacement: 'Keep (already quantum-resistant)', fips: 'FIPS 197', rx: /\bAES[-_ ]?256(?:[-_ ]?(?:GCM|CBC|CTR))?\b/gi },
  { id: 'ML-KEM (Kyber)', family: 'PQC KEM', quantumRisk: 'Quantum-Safe', hndl: 'None', breakBy: 'NIST FIPS 203 lattice-hard', replacement: 'Standard compliant', fips: 'FIPS 203', rx: /\b(?:ML-KEM(?:-(?:512|768|1024))?|X25519MLKEM768|Kyber(?:512|768|1024)?)\b/gi },
  { id: 'ML-DSA (Dilithium)', family: 'PQC Signature', quantumRisk: 'Quantum-Safe', hndl: 'None', breakBy: 'NIST FIPS 204 lattice-hard', replacement: 'Standard compliant', fips: 'FIPS 204', rx: /\b(?:ML-DSA(?:-(?:44|65|87))?|Dilithium[235]?)\b/gi },
  { id: 'SLH-DSA (SPHINCS+)', family: 'PQC Signature', quantumRisk: 'Quantum-Safe', hndl: 'None', breakBy: 'NIST FIPS 205 stateless hash-based', replacement: 'Standard compliant', fips: 'FIPS 205', rx: /\b(?:SLH-DSA(?:-[A-Z0-9-]+)?|SPHINCS\+?)\b/gi },
];

export const SAMPLE_SCAN_CORPUS = `# Example Enterprise TLS + Auth + Storage Configuration
tls_ciphers: TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256
tls_curves: X25519:prime256v1:secp384r1
jwt_signing_alg: RS256 # RSA-2048 key rotation every 180 days
ssh_host_keys: ssh-rsa, ecdsa-sha2-nistp256, ssh-ed25519
legacy_webhook_hmac: HMAC-SHA1
archive_encryption: AES-256-GCM
backup_wrapping_key: RSA-4096
pqc_pilot_kem: X25519MLKEM768
`;

/**
 * Scan an array of `{ path, content }` documents and produce a structured CBOM audit.
 */
export function scanCryptoInventory(files = []) {
  const findings = [];
  const byAlgo = new Map();
  let scannedBytes = 0;

  for (const f of files) {
    const text = String(f?.content || '');
    const filePath = String(f?.path || 'pasted-config');
    scannedBytes += text.length;
    const lines = text.split(/\r?\n/);

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      if (!line || line.length > 4000) continue;
      for (const rule of CRYPTO_RULES) {
        rule.rx.lastIndex = 0;
        const m = rule.rx.exec(line);
        if (!m) continue;
        findings.push({
          file: filePath,
          line: li + 1,
          match: m[0],
          algorithm: rule.id,
          family: rule.family,
          quantumRisk: rule.quantumRisk,
          hndl: rule.hndl,
          breakBy: rule.breakBy,
          replacement: rule.replacement,
          fips: rule.fips,
          snippet: line.trim().slice(0, 120),
        });
        byAlgo.set(rule.id, (byAlgo.get(rule.id) || 0) + 1);
      }
    }
  }

  const counts = { Critical: 0, Medium: 0, Low: 0, 'Quantum-Safe': 0 };
  for (const h of findings) counts[h.quantumRisk] = (counts[h.quantumRisk] || 0) + 1;

  // Compute PQC readiness score (100 = fully quantum-safe, 0 = critical exposure)
  const total = findings.length;
  const weightedRisk = counts.Critical * 25 + counts.Medium * 8 + counts.Low * 2;
  const safeBonus = Math.min(20, counts['Quantum-Safe'] * 5);
  const readinessScore = total === 0
    ? 100
    : Math.max(0, Math.min(100, Math.round(100 - Math.min(100, weightedRisk) + (counts.Critical === 0 ? safeBonus : 0))));

  const summary = [...byAlgo.entries()].map(([algorithm, count]) => {
    const r = CRYPTO_RULES.find((x) => x.id === algorithm);
    return {
      algorithm,
      count,
      family: r.family,
      quantumRisk: r.quantumRisk,
      hndl: r.hndl,
      replacement: r.replacement,
      fips: r.fips,
    };
  }).sort((a, b) => {
    const rank = { Critical: 0, Medium: 1, Low: 2, 'Quantum-Safe': 3 };
    return (rank[a.quantumRisk] - rank[b.quantumRisk]) || (b.count - a.count);
  });

  return {
    generatedAt: new Date().toISOString(),
    filesScanned: files.length,
    scannedBytes,
    totalFindings: total,
    counts,
    readinessScore,
    grade: readinessScore >= 85 ? 'A (Quantum-Ready)' : readinessScore >= 65 ? 'B (In Transition)' : readinessScore >= 40 ? 'C (Exposed)' : 'D (Critical HNDL Risk)',
    summary,
    findings,
  };
}

/** Export CBOM scan results as CycloneDX 1.6 Cryptography Bill of Materials JSON. */
export function toCycloneDxCbom(audit) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      timestamp: audit.generatedAt,
      tools: [{ vendor: 'Sansqrit Visual', name: 'PQC CBOM Scanner', version: '4.0.0' }],
      properties: [
        { name: 'sansqrit:readinessScore', value: String(audit.readinessScore) },
        { name: 'sansqrit:grade', value: audit.grade },
        { name: 'sansqrit:filesScanned', value: String(audit.filesScanned) },
      ],
    },
    components: audit.summary.map((s, idx) => ({
      type: 'cryptographic-asset',
      'bom-ref': `crypto-${idx + 1}-${s.algorithm.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: s.algorithm,
      cryptoProperties: {
        assetType: 'algorithm',
        algorithmProperties: {
          primitive: s.family.toLowerCase(),
          nistQuantumSecurityLevel: s.quantumRisk === 'Quantum-Safe' ? 3 : 0,
        },
      },
      properties: [
        { name: 'quantumRisk', value: s.quantumRisk },
        { name: 'hndlPriority', value: s.hndl },
        { name: 'occurrences', value: String(s.count) },
        { name: 'recommendedReplacement', value: s.replacement },
        { name: 'standard', value: s.fips },
      ],
    })),
  };
}

// ── 2. NIST FIPS 203 ML-KEM Parameter Table ─────────────────────────────────
export const PQC_BENCHMARK_TABLE = [
  { scheme: 'RSA-2048 (Legacy)', type: 'KEM / Sign', nistLevel: 0, pubKeyBytes: 256, cipherOrSigBytes: 256, quantumStatus: 'Broken by Shor (~4,096 logical qubits)', fips: 'Legacy' },
  { scheme: 'X25519 / ECDH-P256', type: 'Key Exchange', nistLevel: 0, pubKeyBytes: 32, cipherOrSigBytes: 32, quantumStatus: 'Broken by Shor (~2,330 logical qubits)', fips: 'Legacy' },
  { scheme: 'ML-KEM-512 (Kyber512)', type: 'PQC KEM', nistLevel: 1, pubKeyBytes: 800, cipherOrSigBytes: 768, quantumStatus: 'Quantum-Safe (~AES-128 security)', fips: 'FIPS 203' },
  { scheme: 'ML-KEM-768 (Kyber768)', type: 'PQC KEM', nistLevel: 3, pubKeyBytes: 1184, cipherOrSigBytes: 1088, quantumStatus: 'Quantum-Safe (~AES-192, CNSA/TLS default)', fips: 'FIPS 203' },
  { scheme: 'ML-KEM-1024 (Kyber1024)', type: 'PQC KEM', nistLevel: 5, pubKeyBytes: 1568, cipherOrSigBytes: 1568, quantumStatus: 'Quantum-Safe (~AES-256, CNSA 2.0)', fips: 'FIPS 203' },
  { scheme: 'ML-DSA-65 (Dilithium3)', type: 'PQC Signature', nistLevel: 3, pubKeyBytes: 1952, cipherOrSigBytes: 3309, quantumStatus: 'Quantum-Safe (~AES-192)', fips: 'FIPS 204' },
  { scheme: 'SLH-DSA-128f (SPHINCS+)', type: 'Hash Signature', nistLevel: 1, pubKeyBytes: 32, cipherOrSigBytes: 17088, quantumStatus: 'Quantum-Safe (stateless hash-based)', fips: 'FIPS 205' },
];

// ── 3. Interactive Module-LWE ML-KEM Reference Implementation (Z_3329[X]/(X^N+1)) ─
const Q = 3329;
const modQ = (x) => ((x % Q) + Q) % Q;

function makePrng(seed = 42) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s;
  };
}

/** Deterministic FNV-1a-256-like 32-byte digest for zero-dep FO transform simulation. */
function hashBytes(bytes, domain = 0) {
  const out = new Uint8Array(32);
  let h1 = (0x811c9dc5 ^ domain) >>> 0;
  let h2 = (0x9e3779b9 ^ (domain * 31)) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (bytes[i] + i), 0x85ebca6b) >>> 0;
  }
  for (let j = 0; j < 32; j++) {
    h1 = Math.imul(h1 ^ (j + 17), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((h1 >>> 8) & 0xff), 0xc2b2ae35) >>> 0;
    out[j] = (h1 ^ (h2 >>> 16)) & 0xff;
  }
  return out;
}

const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Negacyclic polynomial multiplication in Z_3329[X]/(X^N + 1). */
export function polyMul(a, b) {
  const N = a.length;
  const out = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const ai = a[i];
    if (!ai) continue;
    for (let j = 0; j < N; j++) {
      const k = i + j;
      if (k < N) out[k] = modQ(out[k] + ai * b[j]);
      else out[k - N] = modQ(out[k - N] - ai * b[j]);
    }
  }
  return out;
}

export function polyAdd(a, b) {
  const out = new Int32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = modQ(a[i] + b[i]);
  return out;
}

export function polySub(a, b) {
  const out = new Int32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = modQ(a[i] - b[i]);
  return out;
}

function sampleUniformPoly(N, rand) {
  const p = new Int32Array(N);
  for (let i = 0; i < N; i++) p[i] = rand() % Q;
  return p;
}

/** Centered binomial distribution CBD_eta (eta = 2 gives noise in [-2, +2]). */
function sampleCbdPoly(N, eta, rand) {
  const p = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    let a = 0, b = 0;
    const r = rand();
    for (let j = 0; j < eta; j++) {
      a += (r >>> j) & 1;
      b += (r >>> (j + eta)) & 1;
    }
    p[i] = modQ(a - b);
  }
  return p;
}

function vecInner(u, v) {
  let acc = new Int32Array(u[0].length);
  for (let i = 0; i < u.length; i++) acc = polyAdd(acc, polyMul(u[i], v[i]));
  return acc;
}

function encodeBitsToPoly(bits, N) {
  const p = new Int32Array(N);
  const half = Math.floor((Q + 1) / 2); // 1665
  for (let i = 0; i < N; i++) p[i] = bits[i % bits.length] ? half : 0;
  return p;
}

function decodePolyToBits(poly) {
  const bits = new Uint8Array(poly.length);
  for (let i = 0; i < poly.length; i++) {
    const v = modQ(poly[i]);
    // Distance to 1665 vs 0 (or 3329)
    const d1 = Math.abs(v - 1665);
    const d0 = Math.min(v, Q - v);
    bits[i] = d1 < d0 ? 1 : 0;
  }
  return bits;
}

function serializeCt(u, v) {
  const total = (u.length + 1) * v.length * 2;
  const bytes = new Uint8Array(total);
  let p = 0;
  for (const poly of [...u, v]) {
    for (let i = 0; i < poly.length; i++) {
      bytes[p++] = poly[i] & 0xff;
      bytes[p++] = (poly[i] >>> 8) & 0xff;
    }
  }
  return bytes;
}

/**
 * Run a complete, inspectable Module-LWE ML-KEM KeyGen -> Encapsulate -> Decapsulate
 * session (with optional 1-bit ciphertext tamper test proving Fujisaki-Okamoto implicit rejection).
 *
 * @param {{ k?: number, n?: number, eta?: number, seed?: number, tamperBit?: boolean }} opts
 */
export function runMlKemLab({ k = 3, n = 32, eta = 2, seed = 2026, tamperBit = false } = {}) {
  const K = Math.max(2, Math.min(4, Number(k) || 3)); // 2=ML-KEM-512, 3=ML-KEM-768, 4=ML-KEM-1024
  const N = [16, 32, 64, 256].includes(Number(n)) ? Number(n) : 32;
  const rand = makePrng(seed);

  // 1. KeyGen: A in R_q^(k x k), s, e in CBD_eta^k, t = A*s + e
  const A = Array.from({ length: K }, () => Array.from({ length: K }, () => sampleUniformPoly(N, rand)));
  const s = Array.from({ length: K }, () => sampleCbdPoly(N, eta, rand));
  const e = Array.from({ length: K }, () => sampleCbdPoly(N, eta, rand));
  const t = A.map((row, i) => polyAdd(vecInner(row, s), e[i]));
  const zFallback = new Uint8Array(32).map(() => rand() & 0xff);

  // 2. Encapsulate: random message bits m (length N), deterministic coins from H(m)
  const msgBits = new Uint8Array(N).map(() => rand() & 1);
  const encryptFromMsg = (bits) => {
    const coinDigest = hashBytes(bits, 0x51);
    const coinSeed = ((coinDigest[0] << 24) | (coinDigest[1] << 16) | (coinDigest[2] << 8) | coinDigest[3]) >>> 0;
    const cRand = makePrng(coinSeed);
    const r = Array.from({ length: K }, () => sampleCbdPoly(N, eta, cRand));
    const e1 = Array.from({ length: K }, () => sampleCbdPoly(N, eta, cRand));
    const e2 = sampleCbdPoly(N, eta, cRand);
    // u = A^T * r + e1
    const u = Array.from({ length: K }, (_, j) => {
      let acc = new Int32Array(N);
      for (let i = 0; i < K; i++) acc = polyAdd(acc, polyMul(A[i][j], r[i]));
      return polyAdd(acc, e1[j]);
    });
    const mPoly = encodeBitsToPoly(bits, N);
    const v = polyAdd(polyAdd(vecInner(t, r), e2), mPoly);
    return { u, v };
  };

  const ctOrig = encryptFromMsg(msgBits);
  const ctOrigBytes = serializeCt(ctOrig.u, ctOrig.v);
  const sharedAlice = toHex(hashBytes(new Uint8Array([...msgBits, ...hashBytes(ctOrigBytes, 0x11)]), 0x77));

  // Optional active-attacker tamper injection into ciphertext v[0]
  const ctRecv = {
    u: ctOrig.u.map((p) => new Int32Array(p)),
    v: new Int32Array(ctOrig.v),
  };
  if (tamperBit) ctRecv.v[0] = modQ(ctRecv.v[0] + 1665); // flip MSB of coeff 0
  const ctRecvBytes = serializeCt(ctRecv.u, ctRecv.v);

  // 3. Decapsulate + Fujisaki-Okamoto re-encryption check
  const noisyMsgPoly = polySub(ctRecv.v, vecInner(s, ctRecv.u));
  const recoveredBits = decodePolyToBits(noisyMsgPoly);
  const reEnc = encryptFromMsg(recoveredBits);
  const reEncBytes = serializeCt(reEnc.u, reEnc.v);

  let ctEqual = reEncBytes.length === ctRecvBytes.length;
  for (let i = 0; ctEqual && i < ctRecvBytes.length; i++) if (reEncBytes[i] !== ctRecvBytes[i]) ctEqual = false;

  const sharedBob = ctEqual
    ? toHex(hashBytes(new Uint8Array([...recoveredBits, ...hashBytes(ctRecvBytes, 0x11)]), 0x77))
    : toHex(hashBytes(new Uint8Array([...zFallback, ...hashBytes(ctRecvBytes, 0x99)]), 0xee));

  const bitErrors = msgBits.reduce((acc, b, i) => acc + (b !== recoveredBits[i] ? 1 : 0), 0);
  const profileName = K === 2 ? 'ML-KEM-512' : K === 4 ? 'ML-KEM-1024' : 'ML-KEM-768';
  const fipsRow = PQC_BENCHMARK_TABLE.find((r) => r.scheme.startsWith(profileName));

  return {
    profile: profileName,
    ringParams: { q: Q, n: N, k: K, eta },
    fipsStandardSizes: { pubKeyBytes: fipsRow.pubKeyBytes, ciphertextBytes: fipsRow.cipherOrSigBytes, sharedSecretBytes: 32 },
    tampered: Boolean(tamperBit),
    foReEncryptionMatched: ctEqual,
    implicitRejectionTriggered: !ctEqual,
    recoveredBitErrors: bitErrors,
    secretsMatch: sharedAlice === sharedBob,
    sharedSecretAlice: sharedAlice,
    sharedSecretBob: sharedBob,
    publicKeyPreview: [...t[0].slice(0, 8)],
    secretKeyPreview: [...s[0].slice(0, 8)].map((x) => (x > Q / 2 ? x - Q : x)),
    ciphertextPreview: [...ctRecv.v.slice(0, 8)],
    messageBitsPreview: [...msgBits.slice(0, 16)].join(''),
    recoveredBitsPreview: [...recoveredBits.slice(0, 16)].join(''),
    truthLabel: N === 256 ? 'educational-full-ring' : 'educational-reduced-ring',
  };
}
