/**
 * public/app/q3d/atomic_physics.js — Pure offline atomic, orbital, thermal, Zeeman/Stark,
 * spectroscopy, and atom-to-atom LCAO molecular bonding physics engine for all 118 elements.
 *
 * Truth Labels:
 *   - Hydrogenic wavefunctions R_{n,l}(r) * Y_l^m(theta, phi): `analytic` (exact 1-electron)
 *   - Multi-electron Slater Z_eff, LCAO bonds, Morse potentials, thermal Boltzmann occupancy: `illustrative`
 */

// Complete 118-element periodic table compact dataset:
// [Z, sym, name, mass, radiusPm, ieEv, en, category, spectraNm[]]
const RAW_ELEMENTS = [
  [1,'H','Hydrogen',1.008,53,13.60,2.20,'nonmetal',[656,486,434,410]],
  [2,'He','Helium',4.003,31,24.59,0,'noble',[588,502,447,668]],
  [3,'Li','Lithium',6.94,167,5.39,0.98,'alkali',[671,610,460]],
  [4,'Be','Beryllium',9.012,112,9.32,1.57,'alkaline',[457,332,235]],
  [5,'B','Boron',10.81,87,8.30,2.04,'metalloid',[582,494,250]],
  [6,'C','Carbon',12.01,67,11.26,2.55,'nonmetal',[658,505,427]],
  [7,'N','Nitrogen',14.01,56,14.53,3.04,'nonmetal',[500,568,648]],
  [8,'O','Oxygen',16.00,48,13.62,3.44,'nonmetal',[777,616,533,437]],
  [9,'F','Fluorine',19.00,42,17.42,3.98,'halogen',[686,690,704]],
  [10,'Ne','Neon',20.18,38,21.56,0,'noble',[585,614,640,703]],
  [11,'Na','Sodium',22.99,190,5.14,0.93,'alkali',[589,590,819,569]],
  [12,'Mg','Magnesium',24.31,145,7.65,1.31,'alkaline',[518,517,384]],
  [13,'Al','Aluminium',26.98,118,5.99,1.61,'post-transition',[396,394,309]],
  [14,'Si','Silicon',28.09,111,8.15,1.90,'metalloid',[505,635,391]],
  [15,'P','Phosphorus',30.97,98,10.49,2.19,'nonmetal',[604,543,459]],
  [16,'S','Sulfur',32.06,88,10.36,2.58,'nonmetal',[545,469,676]],
  [17,'Cl','Chlorine',35.45,79,12.97,3.16,'halogen',[479,522,542]],
  [18,'Ar','Argon',39.95,71,15.76,0,'noble',[750,697,416,811]],
  [19,'K','Potassium',39.10,243,4.34,0.82,'alkali',[766,770,404]],
  [20,'Ca','Calcium',40.08,194,6.11,1.00,'alkaline',[423,616,644]],
  [21,'Sc','Scandium',44.96,184,6.56,1.36,'transition',[402,508,567]],
  [22,'Ti','Titanium',47.87,176,6.83,1.54,'transition',[498,453,399]],
  [23,'V','Vanadium',50.94,171,6.75,1.63,'transition',[438,488,572]],
  [24,'Cr','Chromium',52.00,166,6.77,1.66,'transition',[425,521,359]],
  [25,'Mn','Manganese',54.94,161,7.43,1.55,'transition',[403,482,534]],
  [26,'Fe','Iron',55.85,156,7.90,1.83,'transition',[438,527,372,496]],
  [27,'Co','Cobalt',58.93,152,7.88,1.88,'transition',[412,484,536]],
  [28,'Ni','Nickel',58.69,149,7.64,1.91,'transition',[352,471,547]],
  [29,'Cu','Copper',63.55,145,7.73,1.90,'transition',[511,522,578]],
  [30,'Zn','Zinc',65.38,142,9.39,1.65,'transition',[481,472,636]],
  [31,'Ga','Gallium',69.72,136,6.00,1.81,'post-transition',[417,403]],
  [32,'Ge','Germanium',72.63,125,7.90,2.01,'metalloid',[423,469]],
  [33,'As','Arsenic',74.92,114,9.79,2.18,'metalloid',[454,533]],
  [34,'Se','Selenium',78.97,103,9.75,2.55,'nonmetal',[474,523]],
  [35,'Br','Bromine',79.90,94,11.81,2.96,'halogen',[470,482,635]],
  [36,'Kr','Krypton',83.80,88,14.00,3.00,'noble',[557,587,760]],
  [37,'Rb','Rubidium',85.47,265,4.18,0.82,'alkali',[780,795,420]],
  [38,'Sr','Strontium',87.62,219,5.69,0.95,'alkaline',[461,679,408]],
  [39,'Y','Yttrium',88.91,212,6.22,1.22,'transition',[410,464]],
  [40,'Zr','Zirconium',91.22,206,6.63,1.33,'transition',[469,482]],
  [41,'Nb','Niobium',92.91,198,6.76,1.60,'transition',[406,508]],
  [42,'Mo','Molybdenum',95.95,190,7.09,2.16,'transition',[551,386]],
  [43,'Tc','Technetium',98,183,7.28,1.90,'transition',[429,426]],
  [44,'Ru','Ruthenium',101.1,178,7.36,2.20,'transition',[455,471]],
  [45,'Rh','Rhodium',102.9,173,7.46,2.28,'transition',[437,519]],
  [46,'Pd','Palladium',106.4,169,8.34,2.20,'transition',[421,516]],
  [47,'Ag','Silver',107.9,165,7.58,1.93,'transition',[521,547,328]],
  [48,'Cd','Cadmium',112.4,161,8.99,1.69,'transition',[644,509,480]],
  [49,'In','Indium',114.8,156,5.79,1.78,'post-transition',[451,410]],
  [50,'Sn','Tin',118.7,145,7.34,1.96,'post-transition',[452,563]],
  [51,'Sb','Antimony',121.8,133,8.61,2.05,'metalloid',[435,556]],
  [52,'Te','Tellurium',127.6,123,9.01,2.10,'metalloid',[466,570]],
  [53,'I','Iodine',126.9,115,10.45,2.66,'halogen',[516,546,608]],
  [54,'Xe','Xenon',131.3,108,12.13,2.60,'noble',[467,484,823]],
  [55,'Cs','Cesium',132.9,298,3.89,0.79,'alkali',[852,894,455]],
  [56,'Ba','Barium',137.3,253,5.21,0.89,'alkaline',[554,493,650]],
  [57,'La','Lanthanum',138.9,195,5.58,1.10,'lanthanide',[412,550]],
  [58,'Ce','Cerium',140.1,185,5.54,1.12,'lanthanide',[418,527]],
  [59,'Pr','Praseodymium',140.9,247,5.47,1.13,'lanthanide',[422,495]],
  [60,'Nd','Neodymium',144.2,206,5.53,1.14,'lanthanide',[430,492]],
  [61,'Pm','Promethium',145,205,5.58,1.13,'lanthanide',[442,495]],
  [62,'Sm','Samarium',150.4,238,5.64,1.17,'lanthanide',[442,476]],
  [63,'Eu','Europium',152.0,231,5.67,1.20,'lanthanide',[459,463,665]],
  [64,'Gd','Gadolinium',157.3,233,6.15,1.20,'lanthanide',[422,501]],
  [65,'Tb','Terbium',158.9,225,5.86,1.20,'lanthanide',[433,545]],
  [66,'Dy','Dysprosium',162.5,228,5.94,1.22,'lanthanide',[421,458]],
  [67,'Ho','Holmium',164.9,226,6.02,1.23,'lanthanide',[410,598]],
  [68,'Er','Erbium',167.3,226,6.11,1.24,'lanthanide',[401,583]],
  [69,'Tm','Thulium',168.9,222,6.18,1.25,'lanthanide',[411,563]],
  [70,'Yb','Ytterbium',173.0,222,6.25,1.10,'lanthanide',[399,556,369]],
  [71,'Lu','Lutetium',175.0,217,5.43,1.27,'lanthanide',[452,540]],
  [72,'Hf','Hafnium',178.5,208,6.83,1.30,'transition',[409,531]],
  [73,'Ta','Tantalum',180.9,200,7.55,1.50,'transition',[420,540]],
  [74,'W','Tungsten',183.8,193,7.86,2.36,'transition',[429,505]],
  [75,'Re','Rhenium',186.2,188,7.83,1.90,'transition',[489,527]],
  [76,'Os','Osmium',190.2,185,8.44,2.20,'transition',[442,479]],
  [77,'Ir','Iridium',192.2,180,8.97,2.20,'transition',[439,544]],
  [78,'Pt','Platinum',195.1,177,8.96,2.28,'transition',[449,530]],
  [79,'Au','Gold',197.0,174,9.23,2.54,'transition',[479,584,628]],
  [80,'Hg','Mercury',200.6,171,10.44,2.00,'transition',[546,436,577,405]],
  [81,'Tl','Thallium',204.4,156,6.11,1.62,'post-transition',[535,378]],
  [82,'Pb','Lead',207.2,154,7.42,2.33,'post-transition',[406,500]],
  [83,'Bi','Bismuth',209.0,143,7.29,2.02,'post-transition',[472,520]],
  [84,'Po','Polonium',209,135,8.41,2.00,'post-transition',[417,540]],
  [85,'At','Astatine',210,127,9.32,2.20,'halogen',[470,560]],
  [86,'Rn','Radon',222,120,10.75,2.20,'noble',[745,705]],
  [87,'Fr','Francium',223,348,4.07,0.70,'alkali',[718,817]],
  [88,'Ra','Radium',226,283,5.28,0.90,'alkaline',[483,581]],
  [89,'Ac','Actinium',227,195,5.17,1.10,'actinide',[418,481]],
  [90,'Th','Thorium',232.0,180,6.31,1.30,'actinide',[438,504]],
  [91,'Pa','Protactinium',231.0,180,5.89,1.50,'actinide',[425,512]],
  [92,'U','Uranium',238.0,175,6.19,1.38,'actinide',[424,503,591]],
  [93,'Np','Neptunium',237,175,6.27,1.36,'actinide',[436,508]],
  [94,'Pu','Plutonium',244,175,6.03,1.28,'actinide',[446,520]],
  [95,'Am','Americium',243,175,5.97,1.30,'actinide',[466,540]],
  [96,'Cm','Curium',247,176,5.99,1.30,'actinide',[420,515]],
  [97,'Bk','Berkelium',247,176,6.20,1.30,'actinide',[430,520]],
  [98,'Cf','Californium',251,176,6.28,1.30,'actinide',[440,530]],
  [99,'Es','Einsteinium',252,176,6.42,1.30,'actinide',[450,535]],
  [100,'Fm','Fermium',257,176,6.50,1.30,'actinide',[455,540]],
  [101,'Md','Mendelevium',258,176,6.58,1.30,'actinide',[460,545]],
  [102,'No','Nobelium',259,176,6.65,1.30,'actinide',[465,550]],
  [103,'Lr','Lawrencium',266,171,4.90,1.30,'actinide',[470,555]],
  [104,'Rf','Rutherfordium',267,157,6.01,1.30,'transition',[440,520]],
  [105,'Db','Dubnium',268,149,6.80,1.30,'transition',[445,525]],
  [106,'Sg','Seaborgium',269,143,7.80,1.30,'transition',[450,530]],
  [107,'Bh','Bohrium',270,141,7.70,1.30,'transition',[455,535]],
  [108,'Hs','Hassium',277,134,7.60,1.30,'transition',[460,540]],
  [109,'Mt','Meitnerium',278,129,8.30,1.30,'transition',[465,545]],
  [110,'Ds','Darmstadtium',281,128,9.60,1.30,'transition',[470,550]],
  [111,'Rg','Roentgenium',282,121,10.6,1.30,'transition',[475,555]],
  [112,'Cn','Copernicium',285,122,12.0,1.30,'transition',[480,560]],
  [113,'Nh','Nihonium',286,136,7.31,1.30,'post-transition',[430,520]],
  [114,'Fl','Flerovium',289,143,8.54,1.30,'post-transition',[440,530]],
  [115,'Mc','Moscovium',290,162,5.58,1.30,'post-transition',[450,540]],
  [116,'Lv','Livermorium',293,175,6.80,1.30,'post-transition',[460,550]],
  [117,'Ts','Tennessine',294,165,7.70,1.30,'halogen',[470,560]],
  [118,'Og','Oganesson',294,157,8.91,1.30,'noble',[480,580]],
];

const SUBSHELLS = [
  [1,0,2],[2,0,2],[2,1,6],[3,0,2],[3,1,6],[4,0,2],[3,2,10],[4,1,6],
  [5,0,2],[4,2,10],[5,1,6],[6,0,2],[4,3,14],[5,2,10],[6,1,6],
  [7,0,2],[5,3,14],[6,2,10],[7,1,6],
];
const L_CHAR = ['s','p','d','f','g'];

export function electronConfig(Z) {
  let rem = Z;
  const filled = [];
  for (const [n, l, cap] of SUBSHELLS) {
    if (rem <= 0) break;
    const cnt = Math.min(cap, rem);
    filled.push({ n, l, label: `${n}${L_CHAR[l]}`, count: cnt, cap });
    rem -= cnt;
  }
  const last = filled[filled.length - 1] || { n: 1, l: 0, count: 1, cap: 2 };
  // Hund's rule spin-orbital boxes for the outermost subshells (last 4)
  const boxes = filled.slice(-4).map((sh) => {
    const orbitals = sh.cap / 2;
    const spins = Array.from({ length: orbitals }, (_, idx) => {
      const up = idx < sh.count;
      const dn = (idx + orbitals) < sh.count;
      return { m: idx - sh.l, up, dn };
    });
    return { ...sh, spins };
  });
  return {
    shells: filled,
    text: filled.map((s) => `${s.label}${sup(s.count)}`).join(' '),
    valenceN: Math.min(5, last.n),
    valenceL: Math.min(3, last.l),
    boxes,
  };
}

function sup(n) {
  const map = '⁰¹²³⁴⁵⁶⁷⁸⁹';
  return String(n).split('').map((c) => map[Number(c)] || c).join('');
}

export const ELEMENTS = RAW_ELEMENTS.map(([Z, sym, name, mass, radiusPm, ieEv, en, category, spectra]) => {
  const cfg = electronConfig(Z);
  // Effective nuclear charge estimate (Slater-inspired)
  const zEff = +(Math.max(1, Z <= 2 ? Z - 0.3 * (Z - 1) : 1 + 0.85 * Math.sqrt(ieEv / 13.6) * cfg.valenceN)).toFixed(2);
  return { Z, sym, name, mass, radiusPm, ieEv, en, category, spectra, zEff, config: cfg };
});

export function getElement(zOrSym) {
  if (typeof zOrSym === 'number') return ELEMENTS[Math.max(0, Math.min(ELEMENTS.length - 1, zOrSym - 1))];
  return ELEMENTS.find((e) => e.sym.toLowerCase() === String(zOrSym).toLowerCase()) || ELEMENTS[10]; // default Na
}

// ── Exact Hydrogenic Wavefunction Math: R_{n,l}(r) * Y_l^m(theta, phi) ────────
function fact(n) {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

/** Generalized Laguerre polynomial L_p^k(x) */
export function assocLaguerre(p, k, x) {
  if (p <= 0) return 1;
  if (p === 1) return 1 + k - x;
  let l0 = 1, l1 = 1 + k - x;
  for (let i = 2; i <= p; i++) {
    const l2 = ((2 * i - 1 + k - x) * l1 - (i - 1 + k) * l0) / i;
    l0 = l1; l1 = l2;
  }
  return l1;
}

/** Associated Legendre polynomial P_l^m(x) for m >= 0 */
export function assocLegendre(l, m, x) {
  let pmm = 1.0;
  if (m > 0) {
    const somx2 = Math.sqrt(Math.max(0, (1 - x) * (1 + x)));
    let f = 1.0;
    for (let i = 1; i <= m; i++) { pmm *= -f * somx2; f += 2.0; }
  }
  if (l === m) return pmm;
  let pmmp1 = x * (2 * m + 1) * pmm;
  if (l === m + 1) return pmmp1;
  let pll = 0;
  for (let ll = m + 2; ll <= l; ll++) {
    pll = ((2 * ll - 1) * x * pmmp1 - (ll + m - 1) * pmm) / (ll - m);
    pmm = pmmp1; pmmp1 = pll;
  }
  return pll;
}

/** Real spherical harmonic Y_{l,m}(theta, phi) */
export function realSphericalHarmonic(l, m, theta, phi) {
  const am = Math.abs(m);
  const norm = Math.sqrt(((2 * l + 1) / (4 * Math.PI)) * (fact(l - am) / fact(l + am)));
  const plm = assocLegendre(l, am, Math.cos(theta));
  if (m === 0) return norm * plm;
  if (m > 0) return Math.SQRT2 * norm * plm * Math.cos(am * phi);
  return Math.SQRT2 * norm * plm * Math.sin(am * phi);
}

/** Normalized hydrogenic radial wavefunction R_{n,l}(r) (in units of scaled Bohr radius a0=1) */
export function radialWave(n, l, r) {
  const rho = (2 * r) / n;
  const norm = Math.sqrt(Math.pow(2 / n, 3) * (fact(n - l - 1) / (2 * n * fact(n + l))));
  return norm * Math.exp(-rho / 2) * Math.pow(rho, l) * assocLaguerre(n - l - 1, 2 * l + 1, rho);
}

/** Evaluate real orbital psi_{n,l,m}(x, y, z) where z is polar axis (visual Y-up maps z->y). */
export function evalOrbital(n, l, m, x, y, z) {
  const r = Math.hypot(x, y, z);
  if (r < 1e-6) return l === 0 ? radialWave(n, 0, 0) / Math.sqrt(4 * Math.PI) : 0;
  const theta = Math.acos(Math.max(-1, Math.min(1, y / r))); // visual Y = quantum Z axis
  const phi = Math.atan2(z, x);
  return radialWave(n, l, r) * realSphericalHarmonic(l, m, theta, phi);
}

export function orbitalName(n, l, m) {
  const names = {
    '0,0': 's',
    '1,-1': 'py', '1,0': 'pz', '1,1': 'px',
    '2,-2': 'dxy', '2,-1': 'dyz', '2,0': 'dz²', '2,1': 'dxz', '2,2': 'dx²−y²',
    '3,-3': 'fy(3x²−y²)', '3,-2': 'fxyz', '3,-1': 'fyz²', '3,0': 'fz³', '3,1': 'fxz²', '3,2': 'fz(x²−y²)', '3,3': 'fx(x²−3y²)',
  };
  return `${n}${names[`${l},${m}`] || L_CHAR[l] || 's'}`;
}

/** Deterministic PRNG for reproducible Born cloud sampling */
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute real physical effects of Temperature T (K), Magnetic Field B (T), and Electric Field E (MV/m).
 */
export function computeThermalEnvironment(el, tempK = 300, bTesla = 0, eField = 0) {
  const kB_eV = 8.617333e-5; // eV / K
  const muB_eV = 5.78838e-5; // eV / T (Bohr magneton)
  const kBT = tempK * kB_eV;
  const gapEv = Math.max(0.8, el.ieEv * 0.42);
  const boltzmannExc = Math.min(0.95, Math.exp(-gapEv / Math.max(1e-5, kBT * 6)));
  const ionizedFrac = Math.min(0.98, Math.exp(-el.ieEv / Math.max(1e-5, kBT * 4)));
  const zeemanSplitEv = muB_eV * bTesla; // per m_l unit
  const larmorGhz = 13.996 * bTesla; // GHz / T
  const starkShiftEv = 0.0025 * eField * eField;
  const dopplerRatio = 7.16e-7 * Math.sqrt(Math.max(0.015, tempK) / Math.max(1, el.mass));
  // Thermal RMS jitter in visual units (smooth log scaling from 15mK -> 5000K)
  const jitter = Math.min(0.45, 0.004 + 0.065 * Math.sqrt(tempK / 300));
  // Thermal de Broglie wavelength in picometers: h / sqrt(2*pi*m*kB*T)
  const deBrogliePm = +(1746 / Math.sqrt(Math.max(1, el.mass) * Math.max(0.015, tempK))).toFixed(2);
  // Quantum regime description
  let regime = 'Cryogenic Ground State (15 mK — QPU Regime)';
  if (tempK > 3200) regime = 'Thermal Ionization / Glowing Plasma';
  else if (tempK > 900) regime = 'Hot Excited Gas (High Thermal Excitation & Doppler Broadening)';
  else if (tempK > 120) regime = 'Ambient Room Temperature (Rapid Decoherence)';
  else if (tempK > 12) regime = 'Liquid Nitrogen / Cryo-CMOS Regime';
  else if (tempK > 0.5) regime = 'Liquid Helium (4 K) Superconducting Regime';
  return { kBT, boltzmannExc, ionizedFrac, zeemanSplitEv, larmorGhz, starkShiftEv, dopplerRatio, jitter, deBrogliePm, regime };
}

/**
 * Sample Born probability cloud |psi_{n,l,m}|^2 into packed Float32Array [x,y,z, r,g,b,a, size].
 */
export function sampleOrbitalCloud(opts) {
  const {
    n = 3, l = 2, m = 0, count = 14000, style = 'phase',
    cutaway = false, pointSize = 1.0, seed = 42,
    tempK = 300, eField = 0, dark = true,
  } = opts;
  const rng = mulberry32(seed + n * 131 + l * 37 + (m + 5) * 17);
  const scaleR = (n * n * 1.45 + 2.4);
  const visScale = 3.1 / scaleR;
  const packed = new Float32Array(count * 8);

  // Estimate peak |psi|^2 via quick probe for rejection sampling
  let maxP = 1e-9;
  for (let i = 0; i < 600; i++) {
    const r = Math.pow(rng(), 0.7) * scaleR * 1.5;
    const ct = rng() * 2 - 1;
    const st = Math.sqrt(Math.max(0, 1 - ct * ct));
    const ph = rng() * Math.PI * 2;
    const psi = evalOrbital(n, l, m, r * st * Math.cos(ph), r * ct, r * st * Math.sin(ph));
    if (psi * psi > maxP) maxP = psi * psi;
  }

  const hotBoost = Math.min(1, Math.max(0, (tempK - 800) / 3800));
  const starkStretch = 1 + eField * 0.045;
  let placed = 0, guard = 0;
  while (placed < count && guard < count * 28) {
    guard++;
    const r = Math.pow(rng(), 0.65) * scaleR * (1.75 + hotBoost * 0.45);
    const ct = rng() * 2 - 1;
    const st = Math.sqrt(Math.max(0, 1 - ct * ct));
    const ph = rng() * Math.PI * 2;
    const x = r * st * Math.cos(ph);
    const y = r * ct;
    const z = r * st * Math.sin(ph);
    if (cutaway && z > 0 && x > 0) continue; // Clean 90-deg front-right cutaway revealing internal nodes!
    const psi = evalOrbital(n, l, m, x, y, z);
    const prob = (psi * psi) / maxP;
    // Slight gamma boost keeps outer nodes crisply visible
    if (rng() > Math.pow(Math.min(1, prob), 0.58) * (0.95 + 0.15 * hotBoost)) continue;

    const o = placed * 8;
    const sx = x * visScale;
    const sy = y * visScale * starkStretch + eField * 0.08 * (psi >= 0 ? 1 : -1);
    const sz = z * visScale;
    packed[o] = sx;
    packed[o + 1] = sy;
    packed[o + 2] = sz;

    const posPhase = psi >= 0;
    const core = Math.pow(Math.min(1, prob), 0.35);
    let rC, gC, bC, aC;
    if (style === 'phase') {
      if (posPhase) {
        rC = dark ? 0.12 + 0.45 * core : 0.02 + 0.15 * core;
        gC = dark ? 0.78 + 0.22 * core : 0.44 + 0.28 * core;
        bC = dark ? 0.98 : 0.76 + 0.20 * core;
      } else {
        rC = dark ? 0.96 : 0.78;
        gC = dark ? 0.28 + 0.38 * core : 0.16 + 0.22 * core;
        bC = dark ? 0.56 + 0.24 * core : 0.48 + 0.22 * core;
      }
    } else if (style === 'heat') {
      rC = 0.25 + 0.75 * core;
      gC = 0.15 + 0.75 * Math.pow(core, 1.3);
      bC = 0.85 - 0.55 * core;
    } else if (style === 'glass') {
      const shell = Math.abs(prob - 0.18) < 0.12 ? 1.0 : 0.35;
      rC = dark ? 0.35 : 0.08;
      gC = dark ? 0.82 : 0.52;
      bC = 0.98;
      aC = (dark ? 0.42 : 0.36) * shell;
    } else {
      // Clean cyan/ice point cloud
      rC = dark ? 0.20 + 0.65 * core : 0.04 + 0.20 * core;
      gC = dark ? 0.72 + 0.28 * core : 0.42 + 0.28 * core;
      bC = dark ? 0.98 : 0.78;
    }
    // High-temperature plasma shift toward incandescent amber-white
    if (hotBoost > 0.05) {
      rC = rC * (1 - hotBoost * 0.55) + 1.0 * hotBoost * 0.55;
      gC = gC * (1 - hotBoost * 0.35) + 0.68 * hotBoost * 0.35;
      bC = bC * (1 - hotBoost * 0.55) + 0.22 * hotBoost * 0.55;
    }
    packed[o + 3] = rC;
    packed[o + 4] = gC;
    packed[o + 5] = bC;
    packed[o + 6] = aC ?? (dark ? (0.38 + 0.50 * core) : (0.34 + 0.48 * core));
    packed[o + 7] = (1.8 + 2.4 * core) * pointSize;
    placed++;
  }
  return { packed, count: placed, radialNodes: Math.max(0, n - l - 1), angularNodes: l };
}

/** Fibonacci-packed 3D proton/neutron positions for atomic nucleus visualization. */
export function nucleusParticles(Z, mass) {
  const total = Math.min(48, Math.max(1, Math.round(mass)));
  const protons = Math.min(total, Math.max(1, Math.round((Z / Math.max(1, mass)) * total)));
  const out = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const baseR = 0.12 + 0.075 * Math.cbrt(total);
  for (let i = 0; i < total; i++) {
    const shell = Math.cbrt((i + 0.5) / total);
    const y = 1 - (2 * (i + 0.5)) / total;
    const rad = Math.sqrt(Math.max(0, 1 - y * y));
    const th = golden * i;
    out.push({
      pos: [Math.cos(th) * rad * baseR * shell, y * baseR * shell, Math.sin(th) * rad * baseR * shell],
      isProton: i < protons,
    });
  }
  return out;
}

// ── Atom-to-Atom Interaction & Molecular Bonding Physics ─────────────────────
export const BOND_PRESETS = [
  { id: 'h2_sigma', name: 'H₂ Covalent (σ s–s)', atoms: ['H', 'H'], mode: 'sigma_ss', rEq: 0.74, dE: 4.52, a: 1.94, omegaCm: 4401, dipole: 0.00, desc: 'Constructive 1s + 1s overlap builds electron density between protons, lowering energy to −4.52 eV at 0.74 Å.' },
  { id: 'h2_anti', name: 'H₂* Antibonding (σ*)', atoms: ['H', 'H'], mode: 'sigma_anti', rEq: 0.74, dE: 4.52, a: 1.94, omegaCm: 0, dipole: 0.00, desc: 'Destructive 1s − 1s interference opens a nodal plane between the nuclei; repulsive at every distance.' },
  { id: 'h2_plus', name: 'H₂⁺ One-Electron Bond (σ½)', atoms: ['H', 'H'], mode: 'sigma_ss', rEq: 1.06, dE: 2.65, a: 1.44, omegaCm: 2322, dipole: 0.00, desc: 'Simplest molecular ion — a single delocalized electron binds two protons at 1.06 Å (Pauling benchmark).' },
  { id: 'heh_polar', name: 'HeH⁺ Polar Covalent (Primordial)', atoms: ['He', 'H'], mode: 'polar', rEq: 0.77, dE: 2.04, a: 2.30, omegaCm: 3228, dipole: 1.66, desc: 'The universe’s first molecule — asymmetric electron sharing pulled toward Helium’s Z=2 nucleus.' },
  { id: 'lih_polar', name: 'LiH Polar Hydride (VQE Benchmark)', atoms: ['Li', 'H'], mode: 'polar', rEq: 1.60, dE: 2.43, a: 1.13, omegaCm: 1406, dipole: 5.88, desc: 'Canonical quantum-chemistry VQE molecule with strong charge polarization toward Hydrogen (μ = 5.88 D).' },
  { id: 'hf_polar', name: 'HF Polar Covalent (Hydrogen Fluoride)', atoms: ['H', 'F'], mode: 'polar', rEq: 0.92, dE: 5.87, a: 2.22, omegaCm: 4138, dipole: 1.83, desc: 'Strong polar 1s–2p_σ covalent bond with high electronegativity contrast and 5.87 eV dissociation energy.' },
  { id: 'hcl_polar', name: 'HCl Polar Covalent (Hydrogen Chloride)', atoms: ['H', 'Cl'], mode: 'polar', rEq: 1.27, dE: 4.43, a: 1.87, omegaCm: 2991, dipole: 1.08, desc: 'Classic IR-active heteronuclear rotor benchmark with 2991 cm⁻¹ fundamental stretch.' },
  { id: 'pp_sigma', name: 'F₂ Axial Single Bond (σ p–p)', atoms: ['F', 'F'], mode: 'sigma_pp', rEq: 1.41, dE: 1.66, a: 2.85, omegaCm: 917, dipole: 0.00, desc: 'Head-on 2p_x + 2p_x lobe overlap concentrates charge along the internuclear axis; lone-pair repulsion weakens D_e.' },
  { id: 'o2_double', name: 'O₂ Paramagnetic Double Bond (σ + π)', atoms: ['O', 'O'], mode: 'pi_pp', rEq: 1.21, dE: 5.12, a: 2.66, omegaCm: 1580, dipole: 0.00, desc: 'Triplet ground state (³Σ_g⁻) with two unpaired π* electrons giving molecular oxygen strong paramagnetism.' },
  { id: 'pp_pi', name: 'N₂ Triple Bond (σ + 2π p–p)', atoms: ['N', 'N'], mode: 'pi_pp', rEq: 1.10, dE: 9.79, a: 2.68, omegaCm: 2359, dipole: 0.00, desc: 'One σ and two orthogonal π bonds lock dinitrogen into a 9.79 eV triple bond (major multi-reference VQE challenge).' },
  { id: 'co_triple', name: 'CO Carbon Monoxide (Triple Bond)', atoms: ['C', 'O'], mode: 'pi_pp', rEq: 1.13, dE: 11.09, a: 2.30, omegaCm: 2170, dipole: 0.11, desc: 'Strongest neutral diatomic chemical bond (11.09 eV) with near-zero dipole pointing slightly toward Carbon.' },
  { id: 'no_radical', name: 'NO Nitric Oxide Radical (Order 2.5)', atoms: ['N', 'O'], mode: 'pi_pp', rEq: 1.15, dE: 6.50, a: 2.75, omegaCm: 1904, dipole: 0.16, desc: 'Open-shell doublet radical with a single unpaired electron in the π* antibonding orbital.' },
  { id: 'nacl_ionic', name: 'NaCl Ionic Transfer (Na⁺Cl⁻)', atoms: ['Na', 'Cl'], mode: 'ionic', rEq: 2.36, dE: 4.26, a: 1.32, omegaCm: 366, dipole: 9.00, desc: 'Sodium transfers its outer 3s electron toward Chlorine below the harpoon radius, creating a strong ionic dipole.' },
  { id: 'lif_ionic', name: 'LiF Extreme Ionic Bond (Li⁺F⁻)', atoms: ['Li', 'F'], mode: 'ionic', rEq: 1.56, dE: 5.98, a: 1.55, omegaCm: 910, dipole: 6.33, desc: 'Prototype avoided-crossing ionic/covalent curve benchmark with ~85% ionic character at equilibrium.' },
  { id: 'beh2_linear', name: 'BeH₂ Linear sp Hybrid (180°)', atoms: ['Be', 'H', 'H'], mode: 'vsepr_linear3', rEq: 1.33, dE: 6.92, a: 1.75, omegaCm: 2178, dipole: 0.00, desc: 'Symmetric linear triatomic VQE benchmark (Kandala et al., Nature 2017) with two sp-hybridized Be–H bonds.' },
  { id: 'co2_linear', name: 'CO₂ Linear Double Bonds (180°)', atoms: ['C', 'O', 'O'], mode: 'vsepr_linear3', rEq: 1.16, dE: 16.56, a: 2.25, omegaCm: 2349, dipole: 0.00, desc: 'Centrosymmetric linear O=C=O with zero permanent dipole and strong IR-active asymmetric stretch.' },
  { id: 'h2o_vsepr', name: 'H₂O Bent VSEPR (104.5°)', atoms: ['O', 'H', 'H'], mode: 'vsepr_h2o', rEq: 0.96, dE: 9.51, a: 2.28, omegaCm: 3657, dipole: 1.85, desc: 'Two lone pairs on Oxygen compress the H–O–H bond angle from 109.5° down to 104.5°.' },
  { id: 'bh3_trigonal', name: 'BH₃ Trigonal Planar sp² (120°)', atoms: ['B', 'H', 'H', 'H'], mode: 'vsepr_trigonal', rEq: 1.19, dE: 11.4, a: 1.88, omegaCm: 2508, dipole: 0.00, desc: 'Electron-deficient sp² planar geometry with an empty perpendicular 2p_z orbital.' },
  { id: 'nh3_vsepr', name: 'NH₃ Trigonal Pyramidal (107.8°)', atoms: ['N', 'H', 'H', 'H'], mode: 'vsepr_nh3', rEq: 1.01, dE: 12.0, a: 2.15, omegaCm: 3337, dipole: 1.47, desc: 'Single lone pair drives umbrella double-well quantum tunneling inversion at 23.87 GHz (ammonia maser!).' },
  { id: 'ch4_vsepr', name: 'CH₄ Tetrahedral sp³ (109.5°)', atoms: ['C', 'H', 'H', 'H', 'H'], mode: 'vsepr_ch4', rEq: 1.09, dE: 17.2, a: 1.86, omegaCm: 2917, dipole: 0.00, desc: 'Four equivalent sp³ hybrid lobes arrange symmetrically at 109.5° tetrahedral vertices.' },
];

export function evalBondPhysics(presetId, R, tempK = 300) {
  const pr = BOND_PRESETS.find((b) => b.id === presetId) || BOND_PRESETS[0];
  const rClamped = Math.max(0.35, Math.min(3.6, R));
  const x = Math.exp(-pr.a * (rClamped - pr.rEq));
  let energyEv;
  if (pr.mode === 'sigma_anti') {
    // Repulsive antibonding curve (always positive, rises sharply at short R)
    energyEv = pr.dE * (0.55 * x * x + 0.65 * x);
  } else {
    energyEv = pr.dE * Math.pow(1 - x, 2) - pr.dE;
  }
  // Exact 1s-1s Slater overlap integral S(R) = (1 + R/a0 + R^2/(3*a0^2)) * exp(-R/a0)
  const rho = rClamped / 0.529;
  const overlap = Math.min(1, (1 + rho + (rho * rho) / 3) * Math.exp(-rho));
  const kBT = tempK * 8.617333e-5;
  const zpeEv = pr.omegaCm ? +(0.5 * pr.omegaCm * 1.2398e-4).toFixed(3) : 0;
  // Thermal vibrational amplitude & dissociation check
  const dissocRatio = pr.mode === 'sigma_anti' ? 1 : Math.min(1.5, (kBT * 3.2) / Math.max(0.5, pr.dE));
  const dissociated = pr.mode === 'sigma_anti' || dissocRatio > 0.92;
  const vibAmp = Math.min(0.45, 0.015 + 0.18 * Math.sqrt(Math.max(0.015, tempK) / 300));
  const chargeTransfer = pr.mode === 'ionic' ? Math.max(0.05, Math.min(0.95, 1 / (1 + Math.exp((rClamped - 2.9) * 3.5)))) : (pr.mode === 'polar' ? 0.35 : 0);

  return {
    preset: pr,
    R: rClamped,
    energyEv: +energyEv.toFixed(3),
    overlap: +overlap.toFixed(3),
    zpeEv,
    kBT: +kBT.toFixed(4),
    dissociated,
    vibAmp,
    chargeTransfer: +chargeTransfer.toFixed(2),
    dipoleD: +(pr.dipole * (pr.mode === 'ionic' ? chargeTransfer : 1)).toFixed(2),
  };
}

/** Sample 3D LCAO molecular orbital cloud for atom-to-atom interactions. */
export function sampleBondCloud(presetId, R, count = 12000, dark = true, tempK = 300) {
  const pr = BOND_PRESETS.find((b) => b.id === presetId) || BOND_PRESETS[0];
  const rng = mulberry32(991 + Math.round(R * 100) + pr.id.length * 41);
  const packed = new Float32Array(count * 8);
  const halfSep = Math.min(2.6, R * 1.05);
  const hot = Math.min(1, Math.max(0, (tempK - 900) / 3500));

  // Atom centers for VSEPR vs diatomic
  let centers = [[-halfSep, 0, 0], [halfSep, 0, 0]];
  if (pr.mode === 'vsepr_h2o') {
    const d = Math.min(2.4, R * 1.65);
    const a = (104.5 * Math.PI) / 360;
    centers = [[0, 0.3, 0], [-d * Math.sin(a), 0.3 - d * Math.cos(a), 0], [d * Math.sin(a), 0.3 - d * Math.cos(a), 0]];
  } else if (pr.mode === 'vsepr_linear3') {
    const d = Math.min(2.4, R * 1.35);
    centers = [[0, 0, 0], [-d, 0, 0], [d, 0, 0]];
  } else if (pr.mode === 'vsepr_trigonal') {
    const d = Math.min(2.2, R * 1.45);
    centers = [[0, 0, 0], [d, 0, 0], [-0.5 * d, 0, 0.866 * d], [-0.5 * d, 0, -0.866 * d]];
  } else if (pr.mode === 'vsepr_nh3') {
    const d = Math.min(2.2, R * 1.55);
    const r = d * 0.92, dy = -d * 0.38;
    centers = [[0, 0.35, 0], [r, 0.35 + dy, 0], [-0.5 * r, 0.35 + dy, 0.866 * r], [-0.5 * r, 0.35 + dy, -0.866 * r]];
  } else if (pr.mode === 'vsepr_ch4') {
    const d = Math.min(2.3, R * 1.45) / Math.sqrt(3);
    centers = [[0, 0, 0], [d, d, d], [d, -d, -d], [-d, d, -d], [-d, -d, d]];
  }

  let placed = 0, guard = 0;
  while (placed < count && guard < count * 24) {
    guard++;
    const x = (rng() * 2 - 1) * (halfSep + 2.4);
    const y = (rng() * 2 - 1) * 2.5;
    const z = (rng() * 2 - 1) * 2.5;
    let psi = 0;
    if (pr.mode === 'sigma_ss') {
      const rA = Math.hypot(x + halfSep, y, z);
      const rB = Math.hypot(x - halfSep, y, z);
      psi = Math.exp(-rA * 1.25) + Math.exp(-rB * 1.25);
    } else if (pr.mode === 'sigma_anti') {
      const rA = Math.hypot(x + halfSep, y, z);
      const rB = Math.hypot(x - halfSep, y, z);
      psi = Math.exp(-rA * 1.25) - Math.exp(-rB * 1.25);
    } else if (pr.mode === 'sigma_pp') {
      const dxA = x + halfSep, dxB = x - halfSep;
      const rA = Math.hypot(dxA, y, z) + 1e-4, rB = Math.hypot(dxB, y, z) + 1e-4;
      psi = (dxA / rA) * rA * Math.exp(-rA * 1.1) - (dxB / rB) * rB * Math.exp(-rB * 1.1);
    } else if (pr.mode === 'pi_pp') {
      const rA = Math.hypot(x + halfSep, y, z) + 1e-4, rB = Math.hypot(x - halfSep, y, z) + 1e-4;
      psi = y * (Math.exp(-rA * 1.08) + Math.exp(-rB * 1.08));
    } else if (pr.mode === 'ionic' || pr.mode === 'polar') {
      const rA = Math.hypot(x + halfSep, y, z);
      const rB = Math.hypot(x - halfSep, y, z);
      const wB = pr.mode === 'ionic' ? (0.85 + 0.55 * Math.exp(-(R - 1.5) * 0.4)) : 0.72;
      const wA = pr.mode === 'ionic' ? Math.max(0.25, 1.35 - wB * 0.75) : 1.15;
      psi = wA * Math.exp(-rA * 1.35) + wB * Math.exp(-rB * 1.05);
    } else {
      for (const c of centers) {
        const rr = Math.hypot(x - c[0], y - c[1], z - c[2]);
        psi += Math.exp(-rr * 1.45);
      }
    }
    const prob = Math.min(1, psi * psi * (pr.mode.includes('pp') ? 2.6 : 0.95));
    if (rng() > Math.pow(prob, 0.72)) continue;

    const o = placed * 8;
    packed[o] = x; packed[o + 1] = y; packed[o + 2] = z;
    const core = Math.pow(prob, 0.4);
    if (psi >= 0) {
      packed[o + 3] = dark ? (0.85 * core + 0.15) : (0.12 + 0.65 * core);
      packed[o + 4] = dark ? (0.30 + 0.58 * core) : (0.28 + 0.42 * core);
      packed[o + 5] = dark ? (0.78 - 0.35 * core) : (0.78 - 0.35 * core);
    } else {
      packed[o + 3] = dark ? 0.12 : 0.04;
      packed[o + 4] = dark ? (0.68 + 0.3 * core) : (0.48 + 0.2 * core);
      packed[o + 5] = dark ? 0.98 : 0.82;
    }
    if (hot > 0.05) {
      packed[o + 3] = packed[o + 3] * (1 - hot * 0.5) + hot * 0.5;
      packed[o + 4] = packed[o + 4] * (1 - hot * 0.3) + 0.55 * hot * 0.3;
    }
    packed[o + 6] = dark ? (0.36 + 0.50 * core) : (0.32 + 0.46 * core);
    packed[o + 7] = 1.9 + 2.3 * core;
    placed++;
  }
  return { packed, count: placed, centers };
}

/** Convert wavelength (380..750 nm) to crisp RGB hex for the emission spectrograph. */
export function wavelengthToColor(nm) {
  let r = 0, g = 0, b = 0;
  if (nm < 380) { r = 0.45; g = 0.25; b = 0.75; }
  else if (nm < 440) { r = -(nm - 440) / 60; b = 1; }
  else if (nm < 490) { g = (nm - 440) / 50; b = 1; }
  else if (nm < 510) { g = 1; b = -(nm - 510) / 20; }
  else if (nm < 580) { r = (nm - 510) / 70; g = 1; }
  else if (nm < 645) { r = 1; g = -(nm - 645) / 65; }
  else if (nm <= 780) { r = 1; }
  else { r = 0.65; g = 0.15; b = 0.18; }
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
}

// ── Two-Orbital Quantum Superposition & GPU Morph Buffer Builder ─────────────
export const SUPERPOSITION_PRESETS = [
  { id: 'none', name: 'Single Eigenstate ψ(n,ℓ,m)', a: null, b: null, omega: 0 },
  { id: 'dipole', name: '1s + 2pz · Lyman-α Oscillating Electric Dipole', a: [1, 0, 0], b: [2, 1, 0], omega: 2.2 },
  { id: 'dipole_x', name: '1s + 2px · Transverse Lyman-α Dipole', a: [1, 0, 0], b: [2, 1, 1], omega: 2.2 },
  { id: 'stark_2sp', name: '2s + 2pz · Degenerate Hydrogen Stark Dipole', a: [2, 0, 0], b: [2, 1, 0], omega: 1.5 },
  { id: 'stark_2spx', name: '2s + 2px · Planar sp Hybrid Oscillation', a: [2, 0, 0], b: [2, 1, 1], omega: 1.6 },
  { id: 'current', name: '2px + i·2py · Rotating Ring Current (Lz = +ℏ)', a: [2, 1, 1], b: [2, 1, -1], omega: 2.8 },
  { id: 'radial_13s', name: '1s + 3s · Spherical Breathing Monopole', a: [1, 0, 0], b: [3, 0, 0], omega: 2.0 },
  { id: 'quad', name: '2s + 3dz² · Breathing Electric Quadrupole', a: [2, 0, 0], b: [3, 2, 0], omega: 1.8 },
  { id: 'balmer_a', name: '2pz + 3dz² · Balmer-α Axial Transition Beat', a: [2, 1, 0], b: [3, 2, 0], omega: 2.5 },
  { id: 'balmer_pd', name: '2px + 3dxy · Balmer-α Planar Transition', a: [2, 1, 1], b: [3, 2, -2], omega: 2.5 },
  { id: 's3_p3', name: '3s + 3pz · n=3 Shell Stark Polarization', a: [3, 0, 0], b: [3, 1, 0], omega: 1.7 },
  { id: 'd_beat', name: '3dz² + 3dxy · d-Shell Quantum Beat', a: [3, 2, 0], b: [3, 2, -2], omega: 2.4 },
  { id: 'd_current', name: '3dxz + i·3dyz · d-Orbital Magnetic Current', a: [3, 2, 1], b: [3, 2, -1], omega: 2.7 },
  { id: 'pf_oct', name: '3pz + 4fz³ · Octupole Transition Wavepacket', a: [3, 1, 0], b: [4, 3, 0], omega: 2.1 },
  { id: 'ryd_4sp', name: '4s + 4pz · Rydberg n=4 Dipole Oscillation', a: [4, 0, 0], b: [4, 1, 0], omega: 1.4 },
  { id: 'ryd_4df', name: '4dz² + 4fxyz · Rydberg d–f Quantum Beat', a: [4, 2, 0], b: [4, 3, -2], omega: 1.9 },
];

/**
 * Pack two 8-float point clouds into one 12-float GPU morph buffer [x1,y1,z1, x2,y2,z2, r,g,b,a, size, phase]
 * so the WebGL vertex shader smoothly oscillates/morphs 20,000+ particles at 60 FPS with zero CPU stutter.
 */
export function packMorphClouds(cloudA, cloudB) {
  const count = Math.min(cloudA.count, cloudB.count);
  const out = new Float32Array(count * 12);
  for (let i = 0; i < count; i++) {
    const s = i * 8, d = i * 12;
    out[d] = cloudA.packed[s];
    out[d + 1] = cloudA.packed[s + 1];
    out[d + 2] = cloudA.packed[s + 2];
    out[d + 3] = cloudB.packed[s];
    out[d + 4] = cloudB.packed[s + 1];
    out[d + 5] = cloudB.packed[s + 2];
    // Blend color cleanly from both orbitals
    out[d + 6] = 0.55 * cloudA.packed[s + 3] + 0.45 * cloudB.packed[s + 3];
    out[d + 7] = 0.55 * cloudA.packed[s + 4] + 0.45 * cloudB.packed[s + 4];
    out[d + 8] = 0.55 * cloudA.packed[s + 5] + 0.45 * cloudB.packed[s + 5];
    out[d + 9] = Math.max(cloudA.packed[s + 6], cloudB.packed[s + 6]);
    out[d + 10] = 0.5 * (cloudA.packed[s + 7] + cloudB.packed[s + 7]);
    out[d + 11] = (i * 0.6180339) % 1;
  }
  return { packed: out, count };
}

/**
 * Grotrian energy-level diagram model with live Zeeman magnetic sub-level splitting (2l + 1 sublevels).
 */
export function grotrianLevels(el, bFieldT = 0) {
  const muB = 5.78838e-5; // eV / T
  const rungs = [
    { n: 1, l: 0, label: '1s' },
    { n: 2, l: 0, label: '2s' },
    { n: 2, l: 1, label: '2p' },
    { n: 3, l: 0, label: '3s' },
    { n: 3, l: 1, label: '3p' },
    { n: 3, l: 2, label: '3d' },
    { n: 4, l: 0, label: '4s' },
    { n: 4, l: 1, label: '4p' },
  ];
  return rungs.map((rg) => {
    // Screened quantum-defect energy relative to ionization threshold
    const baseEv = -(el.ieEv * Math.pow(el.config.valenceN / (rg.n + rg.l * 0.08), 2));
    const sublevels = [];
    for (let m = -rg.l; m <= rg.l; m++) {
      sublevels.push({ m, energyEv: +(baseEv + muB * m * bFieldT).toFixed(4) });
    }
    return { ...rg, energyEv: +baseEv.toFixed(3), sublevels };
  });
}

// ── Live Animated 3D Chemical Reactions (Quantum Atom Classic inspired) ──────
export const CHEMICAL_REACTIONS = [
  { id: 'h2_form', name: 'H + H → H₂ (Covalent Synthesis)', bondId: 'h2_sigma', rStart: 3.1, rEnd: 0.74, barrierEv: 0.15, deltaHEv: -4.52, desc: 'Two isolated 1s hydrogen atoms approach, overlap constructively, release a 4.52 eV photon, and lock into a bound σ covalent molecule.' },
  { id: 'nacl_harpoon', name: 'Na + Cl → Na⁺Cl⁻ (Ionic Harpoon)', bondId: 'nacl_ionic', rStart: 3.3, rEnd: 2.36, barrierEv: 0.08, deltaHEv: -4.26, desc: 'Below the harpoon crossing radius (~2.9 Å), Sodium’s 3s electron jumps to Chlorine, turning neutral atoms into strongly attracting Na⁺Cl⁻ ions.' },
  { id: 'h2o_combust', name: '2H + O → H₂O (Bent VSEPR Formation)', bondId: 'h2o_vsepr', rStart: 2.6, rEnd: 0.96, barrierEv: 0.65, deltaHEv: -9.51, desc: 'Hydrogen atoms bond to Oxygen’s 2p orbitals while two lone pairs compress the geometry into the 104.5° bent water molecule.' },
  { id: 'lih_form', name: 'Li + H → LiH (Polar Hydride)', bondId: 'lih_polar', rStart: 3.2, rEnd: 1.60, barrierEv: 0.12, deltaHEv: -2.43, desc: 'Lithium’s 2s valence electron polarizes strongly toward Hydrogen, forming a classic quantum-chemistry VQE benchmark bond.' },
  { id: 'hf_form', name: 'H + F → HF (Fluorination Synthesis)', bondId: 'hf_polar', rStart: 2.9, rEnd: 0.92, barrierEv: 0.18, deltaHEv: -5.87, desc: 'Highly exothermic formation of a tightly bound polar 1s–2p_σ hydrogen fluoride molecule.' },
  { id: 'n2_triple', name: 'N + N → N₂ (Triple-Bond Fixation)', bondId: 'pp_pi', rStart: 2.9, rEnd: 1.10, barrierEv: 0.40, deltaHEv: -9.79, desc: 'Six valence electrons pair across one σ and two orthogonal π orbitals, releasing 9.79 eV.' },
  { id: 'co_form', name: 'C + O → CO (Triple-Bond Carbonyl)', bondId: 'co_triple', rStart: 2.9, rEnd: 1.13, barrierEv: 0.30, deltaHEv: -11.09, desc: 'Forms the strongest neutral diatomic bond in chemistry with dative oxygen π back-donation.' },
  { id: 'nh3_haber', name: '3H + N → NH₃ (Pyramidal Ammonia)', bondId: 'nh3_vsepr', rStart: 2.7, rEnd: 1.01, barrierEv: 0.55, deltaHEv: -12.0, desc: 'Three hydrogens bind to Nitrogen sp³ lobes leaving one lone pair that drives ammonia’s 24 GHz inversion tunneling.' },
];
