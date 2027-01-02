export type Dimension = 2 | 3;
export type AtmoModelId = "nrlmsis21" | "nrlmsis20" | "nrlmsise00" | "ussa1976";
export type FnumMode = "weight_volume" | "uniform_finest" | "budget_limited";
export type WallModel = "diffuse" | "specular" | "cll" | "vanish";
export type FaceBoundary = "o" | "p" | "r" | "s" | "a";
export type CollideModel = "vss" | "vhs" | "none";
export type RegionInsideMode = "any" | "all";
/** Plane that contains the freestream: "xy" = +Y up, "xz" = +Z up (3D only) */
export type AoaPlane = "xy" | "xz";
export type EmitFace = "xlo" | "xhi" | "ylo" | "yhi" | "zlo" | "zhi";

export interface SimConfig {
  collideModel: CollideModel;
  vibrateSmooth: boolean;
  /** collide_modify nearcp: pick near-neighbour collision partners */
  nearCollisionPartner?: boolean;
  emitFaces: EmitFace[];
  createInitialParticles: boolean;
  clipSurf: boolean;
  regionInside: RegionInsideMode;
  balanceGrid: boolean;
  /** Optional periodic dynamic load balancing: fix fbal balance ... rcb part */
  dynamicBalance?: boolean;
  autoSteps: boolean;
  transientSteps: number;
  sampleSteps: number;
  sampleEvery: number;
  statsInterval: number;
  dumpGrid: boolean;
  /** In 3D, dump only cells straddling the symmetry mid-plane to keep flow.*.dat small */
  dumpGridSliceOnly?: boolean;
  dumpSurf: boolean;
}

export const DEFAULT_SIM_CONFIG: SimConfig = {
  collideModel: "vss",
  vibrateSmooth: true,
  nearCollisionPartner: true,
  emitFaces: ["xlo"],
  createInitialParticles: true,
  clipSurf: false,
  regionInside: "any",
  balanceGrid: true,
  dynamicBalance: false,
  autoSteps: true,
  transientSteps: 1000,
  sampleSteps: 2000,
  sampleEvery: 10,
  statsInterval: 100,
  dumpGrid: true,
  dumpGridSliceOnly: false,
  dumpSurf: true,
};

export interface BoxBoundary {
  xlo: FaceBoundary;
  xhi: FaceBoundary;
  ylo: FaceBoundary;
  yhi: FaceBoundary;
  zlo: FaceBoundary;
  zhi: FaceBoundary;
}

export interface WallCondition {
  model: WallModel;
  tempK: number;
  acc: number;
  accN: number;
  accT: number;
  accRot: number;
}

export interface SurfData {
  dim: Dimension;
  points: Record<number, [number, number, number]>;
  lines: [number, number][];
  triangles: [number, number, number][];
  bounds: {
    xmin: number; xmax: number;
    ymin: number; ymax: number;
    zmin: number; zmax: number;
  };
}

export interface BoxRegion {
  level: number;
  xmin: number; xmax: number;
  ymin: number; ymax: number;
  zmin: number; zmax: number;
  cx: number; cy: number; cz: number;
}

export interface SurfValidation {
  openPointIds: number[];
  openEdges: [number, number][];
  zeroLengthLines: number[];
  isWatertight: boolean;
}

export interface SurfTransform {
  invert: boolean;
  rotateDeg: number;
  scale: number;
}

export interface AtmoResult {
  rho_kg_m3: number;
  temp_k: number;
  nrho_m3: number;
  mole_fractions: Record<string, number>;
  mass_fractions: Record<string, number>;
  mean_molar_mass_g_mol: number;
  model_used?: string;
  mfp_m: number;
  rec_dx_m: number;
  rec_dt_s: number;
  fnum: number;
  est_particles: number;
  est_ram_mb: number;
  ppc_finest: number;
  ppc_coarsest: number;
}

function formatAxisBoundary(lo: FaceBoundary, hi: FaceBoundary): string {
  if (lo === "p" || hi === "p") return "p";
  return lo === hi ? lo : `${lo}${hi}`;
}

export function parseSpartaSurf(content: string): SurfData {
  const points: Record<number, [number, number, number]> = {};
  const lines: [number, number][] = [];
  const triangles: [number, number, number][] = [];
  let mode: "points" | "lines" | "triangles" | null = null;
  let dim: Dimension = 2;

  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("Points")) { mode = "points"; continue; }
    if (line.startsWith("Lines")) { mode = "lines"; dim = 2; continue; }
    if (line.startsWith("Triangles")) { mode = "triangles"; dim = 3; continue; }

    const parts = line.split(/\s+/);
    if (mode === "points" && parts.length >= 3) {
      const id = parseInt(parts[0], 10);
      const x = parseFloat(parts[1]);
      const y = parseFloat(parts[2]);
      const z = parts.length >= 4 ? parseFloat(parts[3]) : 0.0;
      if (parts.length >= 4) dim = 3;
      points[id] = [x, y, z];
    } else if (mode === "lines" && parts.length >= 3) {
      lines.push([parseInt(parts[1], 10), parseInt(parts[2], 10)]);
    } else if (mode === "triangles" && parts.length >= 4) {
      triangles.push([
        parseInt(parts[1], 10),
        parseInt(parts[2], 10),
        parseInt(parts[3], 10),
      ]);
    }
  }

  const coords = Object.values(points);
  const xs = coords.map((p) => p[0]);
  const ys = coords.map((p) => p[1]);
  const zs = coords.map((p) => p[2]);

  return {
    dim,
    points,
    lines,
    triangles,
    bounds: {
      xmin: xs.length ? xs.reduce((a, v) => Math.min(a, v)) : -1,
      xmax: xs.length ? xs.reduce((a, v) => Math.max(a, v)) : 1,
      ymin: ys.length ? ys.reduce((a, v) => Math.min(a, v)) : -1,
      ymax: ys.length ? ys.reduce((a, v) => Math.max(a, v)) : 1,
      zmin: dim === 3 && zs.length ? zs.reduce((a, v) => Math.min(a, v)) : -0.5,
      zmax: dim === 3 && zs.length ? zs.reduce((a, v) => Math.max(a, v)) : 0.5,
    },
  };
}

export function validateSurf(surf: SurfData, tol = 1e-7, isAxisym = false): SurfValidation {
  if (surf.dim === 2) {
    const degree: Record<number, number> = {};
    const zeroLengthLines: number[] = [];

    surf.lines.forEach(([p1, p2], idx) => {
      degree[p1] = (degree[p1] || 0) + 1;
      degree[p2] = (degree[p2] || 0) + 1;
      const pt1 = surf.points[p1];
      const pt2 = surf.points[p2];
      if (pt1 && pt2 && Math.hypot(pt2[0] - pt1[0], pt2[1] - pt1[1]) < tol) {
        zeroLengthLines.push(idx + 1);
      }
    });

    const openPointIds = Object.keys(surf.points)
      .map(Number)
      // A half profile may end on the symmetry axis
      .filter((id) => degree[id] !== 2 && !(isAxisym && degree[id] === 1 && Math.abs(surf.points[id][1]) < 1e-6));

    return {
      openPointIds,
      openEdges: [],
      zeroLengthLines,
      isWatertight: openPointIds.length === 0 && zeroLengthLines.length === 0,
    };
  }

  const edgeCount = new Map<string, { count: number; net: number; pair: [number, number] }>();
  const addEdge = (a: number, b: number) => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    const prev = edgeCount.get(key);
    edgeCount.set(key, {
      count: (prev?.count || 0) + 1,
      net: (prev?.net || 0) + (a < b ? 1 : -1),
      pair: [a, b],
    });
  };

  for (const [p1, p2, p3] of surf.triangles) {
    addEdge(p1, p2);
    addEdge(p2, p3);
    addEdge(p3, p1);
  }

  const openEdges: [number, number][] = [];
  // net !== 0: both triangles run the edge the same way, i.e. one is flipped.
  // SPARTA rejects such surfaces as not watertight.
  edgeCount.forEach(({ count, net, pair }) => {
    if (count !== 2 || net !== 0) openEdges.push(pair);
  });

  return {
    openPointIds: [],
    openEdges,
    zeroLengthLines: [],
    isWatertight: openEdges.length === 0,
  };
}

export interface TransformedBounds {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
  zmin: number;
  zmax: number;
}

export function computeTransformedBounds(
  surfData: SurfData | null,
  transform: SurfTransform,
  dim: Dimension
): TransformedBounds {
  if (!surfData) {
    return { xmin: -0.5, xmax: 0.5, ymin: -0.5, ymax: 0.5, zmin: -0.5, zmax: 0.5 };
  }
  const pts = Object.values(surfData.points);
  if (pts.length === 0) {
    return { ...surfData.bounds };
  }

  const s = Number.isFinite(transform.scale) && transform.scale > 0 ? transform.scale : 1;
  const deg = Number.isFinite(transform.rotateDeg) ? transform.rotateDeg : 0;
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  let zmin = Infinity;
  let zmax = -Infinity;

  for (const pt of pts) {
    const sx = pt[0] * s;
    const sy = pt[1] * s;
    const sz = dim === 3 ? pt[2] * s : pt[2];
    const rx = sx * cos - sy * sin;
    const ry = sx * sin + sy * cos;
    if (rx < xmin) xmin = rx;
    if (rx > xmax) xmax = rx;
    if (ry < ymin) ymin = ry;
    if (ry > ymax) ymax = ry;
    if (sz < zmin) zmin = sz;
    if (sz > zmax) zmax = sz;
  }

  return {
    xmin,
    xmax,
    ymin,
    ymax,
    zmin: dim === 3 ? zmin : -0.5,
    zmax: dim === 3 ? zmax : 0.5,
  };
}

function roundCoord(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

export function computeAutoDomainBox(params: {
  dim: Dimension;
  surfData: SurfData | null;
  transform: SurfTransform;
  isAxisym: boolean;
  atmo: AtmoResult;
  velocityMs: number;
  collideModel: CollideModel;
}): BoxRegion {
  const { dim, surfData, transform, isAxisym, atmo, velocityMs, collideModel } = params;
  const b = computeTransformedBounds(surfData, transform, dim);

  const bx = Math.max(b.xmax - b.xmin, 1e-3);
  const by = Math.max(b.ymax - b.ymin, 1e-3);
  const bz = dim === 3 ? Math.max(b.zmax - b.zmin, 1e-3) : 1.0;

  const fullHeight = isAxisym ? Math.max(2.0 * Math.max(b.ymax, 0.0), by) : by;
  const lChar = Math.max(bx, fullHeight, dim === 3 ? bz : 0, 0.1);
  const crossScaleY = Math.max(by, 0.5 * bx, 0.1);
  const crossScaleZ = dim === 3 ? Math.max(bz, 0.5 * bx, 0.1) : 1.0;

  const tempK = Math.max(atmo.temp_k, 1.0);
  const meanMolarMass = Math.max(atmo.mean_molar_mass_g_mol, 1.0);
  const meanMassKg = (meanMolarMass * 1e-3) / 6.02214076e23;
  const cMp = Math.sqrt((2.0 * 1.380649e-23 * tempK) / meanMassKg);
  const vMag = Math.abs(Number.isFinite(velocityMs) ? velocityMs : 0);
  const speedRatio = vMag / Math.max(cMp, 1e-9);
  const s2 = speedRatio * speedRatio;

  // Speed-ratio scaling: tighter upstream/lateral in hypersonic flow, wider in low-speed/transonic
  const padUpFactor =
    dim === 3
      ? 1.0 + 1.4 / (1.0 + 0.4 * s2)
      : 1.2 + 1.8 / (1.0 + 0.4 * s2);
  const padDownFactor =
    dim === 3
      ? 2.2 + 0.8 / (1.0 + 0.4 * s2)
      : 2.8 + 0.8 / (1.0 + 0.4 * s2);
  const padLatFactor =
    dim === 3
      ? 1.1 + 1.2 / (1.0 + 0.35 * s2)
      : 1.4 + 1.6 / (1.0 + 0.35 * s2);

  // Altitude / Knudsen diffuse-shock margin:
  // Peaks in transitional regime (Kn ~ 0.05-1.5) where bow shock broadens to several MFP,
  // and fades in free-molecular regime (Kn >> 1) or collisionless flow where no upstream shock forms.
  let shockMargin = 0.0;
  if (collideModel !== "none" && atmo.mfp_m > 0) {
    const kn = atmo.mfp_m / lChar;
    const collWeight = 1.0 / (1.0 + kn * kn);
    const maxShockMargin = (dim === 3 ? 1.2 : 1.8) * lChar;
    shockMargin = Math.min(4.0 * atmo.mfp_m * collWeight, maxShockMargin);
  }

  const padUp = padUpFactor * lChar + shockMargin;
  const padDown = padDownFactor * lChar;
  const padLatY = padLatFactor * crossScaleY + shockMargin;
  const padLatZ = dim === 3 ? padLatFactor * crossScaleZ + shockMargin : 0.0;

  return {
    level: 1,
    xmin: roundCoord(b.xmin - padUp),
    xmax: roundCoord(b.xmax + padDown),
    ymin: isAxisym ? 0.0 : roundCoord(b.ymin - padLatY),
    ymax: roundCoord(b.ymax + padLatY),
    zmin: dim === 3 ? roundCoord(b.zmin - padLatZ) : -0.5,
    zmax: dim === 3 ? roundCoord(b.zmax + padLatZ) : 0.5,
    cx: 1,
    cy: 1,
    cz: 1,
  };
}

export interface GridMetrics {
  hasDomainBox: boolean;
  domainLx: number;
  domainLy: number;
  domainLz: number;
  domainVolume: number;
  lv1Dx: number;
  lv1Dy: number;
  lv1Dz: number;
  lv1CellVol: number;
  finestDx: number;
  finestDy: number;
  finestDz: number;
  estTotalCells: number;
}

export interface StepDiagnosticWarning {
  level: "error" | "warn" | "info";
  text: string;
}

export interface StepRecommendation {
  cMp: number;
  cMean: number;
  speedRatio: number;
  domainKn: number;
  targetFlowThroughs: number;
  tauFlowS: number;
  stepsPerFlow: number;
  tauCellS: number;
  tauCollS: number | null;
  corrSteps: number;
  corrDriver: "cell_transit" | "collision";
  recTransientSteps: number;
  recSampleEvery: number;
  recSampleSteps: number;
  recStatsInterval: number;
  recIndepSamples: number;
  recFlowThroughs: number;
  recScatterPct: number;
  recLogRows: number;
  sampleLimitedBy: "scatter" | "flow_through";
  currentFlowThroughs: number;
  currentNrepeat: number;
  currentNfreq: number;
  currentEffIndepSamples: number;
  currentScatterPct: number;
  currentVelScatterPct: number | null;
  currentSampleFlowThroughs: number;
  currentLogRows: number;
  transientStatus: "ok" | "warn" | "error";
  correlationStatus: "ok" | "warn";
  scatterStatus: "ok" | "warn" | "error";
  statsStatus: "ok" | "warn";
  warnings: StepDiagnosticWarning[];
}

export function computeGridMetrics(
  dim: Dimension,
  domainBox: BoxRegion | null,
  refineRegions: BoxRegion[],
  nx: number,
  ny: number,
  nz: number,
  isAxisym = false
): GridMetrics {
  const safeNx = Math.max(nx, 1);
  const safeNy = Math.max(ny, 1);
  const effNz = dim === 3 ? Math.max(nz, 1) : 1;
  if (!domainBox) {
    const lv1Dx = 1.0 / safeNx;
    const lv1Dy = 1.0 / safeNy;
    const lv1Dz = dim === 3 ? 1.0 / effNz : 1.0;
    return {
      hasDomainBox: false,
      domainLx: 1.0,
      domainLy: 1.0,
      domainLz: 1.0,
      domainVolume: 1.0,
      lv1Dx,
      lv1Dy,
      lv1Dz,
      lv1CellVol: lv1Dx * lv1Dy * lv1Dz,
      finestDx: lv1Dx,
      finestDy: lv1Dy,
      finestDz: lv1Dz,
      estTotalCells: safeNx * safeNy * effNz,
    };
  }

  const effYmin = isAxisym ? 0.0 : domainBox.ymin;
  const Lx = Math.max(domainBox.xmax - domainBox.xmin, 1e-9);
  const Ly = Math.max(domainBox.ymax - effYmin, 1e-9);
  const Lz = dim === 3 ? Math.max(domainBox.zmax - domainBox.zmin, 1e-9) : 1.0;

  const lv1Dx = Lx / safeNx;
  const lv1Dy = Ly / safeNy;
  const lv1Dz = Lz / effNz;
  let currDx = lv1Dx;
  let currDy = lv1Dy;
  let currDz = lv1Dz;
  const lv1CellVol = lv1Dx * lv1Dy * lv1Dz;
  let totalCells = safeNx * safeNy * effNz;

  for (const r of refineRegions) {
    const cz = dim === 3 ? Math.max(r.cz, 1) : 1;
    const parentVol = currDx * currDy * currDz;
    const regYmin = isAxisym ? Math.max(0.0, r.ymin) : r.ymin;
    const regVol =
      Math.max(r.xmax - r.xmin, 0) *
      Math.max(r.ymax - regYmin, 0) *
      (dim === 3 ? Math.max(r.zmax - r.zmin, 0) : 1.0);
    const coveredParent = Math.max(1, Math.round(regVol / Math.max(parentVol, 1e-18)));
    totalCells += coveredParent * (r.cx * r.cy * cz - 1);
    currDx /= r.cx;
    currDy /= r.cy;
    currDz /= cz;
  }

  return {
    hasDomainBox: true,
    domainLx: Lx,
    domainLy: Ly,
    domainLz: Lz,
    domainVolume: Lx * Ly * Lz,
    lv1Dx,
    lv1Dy,
    lv1Dz,
    lv1CellVol,
    finestDx: currDx,
    finestDy: currDy,
    finestDz: currDz,
    estTotalCells: totalCells,
  };
}

function roundUpNiceSteps(value: number): number {
  const n = Math.max(1, Math.ceil(value));
  if (n <= 20) return n;
  if (n <= 100) return Math.ceil(n / 10) * 10;
  if (n <= 1000) return Math.ceil(n / 50) * 50;
  if (n <= 10000) return Math.ceil(n / 100) * 100;
  return Math.ceil(n / 500) * 500;
}

function roundTo125(value: number): number {
  if (!Number.isFinite(value) || value <= 1) return 1;
  const exp = Math.floor(Math.log10(value));
  const base = Math.pow(10, exp);
  const mantissa = value / base;
  if (mantissa <= 1.25) return Math.max(1, Math.round(1 * base));
  if (mantissa <= 2.5) return Math.max(1, Math.round(2 * base));
  if (mantissa <= 6.5) return Math.max(1, Math.round(5 * base));
  return Math.max(1, Math.round(10 * base));
}

export function estimateStepRecommendation(params: {
  dim: Dimension;
  metrics: GridMetrics;
  atmo: AtmoResult;
  velocityMs: number;
  collideModel: CollideModel;
  createInitialParticles?: boolean;
  wallTempK?: number;
  flowThroughMultiplier?: number;
  targetScatterPct?: number;
  currentSim: Pick<SimConfig, "transientSteps" | "sampleSteps" | "sampleEvery" | "statsInterval">;
}): StepRecommendation {
  const {
    dim,
    metrics,
    atmo,
    velocityMs,
    collideModel,
    createInitialParticles = true,
    wallTempK = 300,
    flowThroughMultiplier,
    targetScatterPct = 1.0,
    currentSim,
  } = params;

  const dt = Math.max(atmo.rec_dt_s, 1e-18);
  const tempK = Math.max(atmo.temp_k, 1.0);
  const meanMolarMass = Math.max(atmo.mean_molar_mass_g_mol, 1.0);
  const meanMassKg = (meanMolarMass * 1e-3) / 6.02214076e23;
  const cMp = Math.sqrt((2.0 * 1.380649e-23 * tempK) / meanMassKg);
  const cMean = cMp * (2.0 / Math.sqrt(Math.PI));
  const vMag = Math.abs(Number.isFinite(velocityMs) ? velocityMs : 0);
  const speedRatio = vMag / Math.max(cMp, 1e-9);
  const domainLx = Math.max(metrics.domainLx, 1e-9);
  const domainKn = atmo.mfp_m > 0 ? atmo.mfp_m / domainLx : Number.POSITIVE_INFINITY;

  // 1. Flow-through time -> Transient Steps (automatically adapted to flow regime & initial fill)
  const uChar = Math.max(vMag, cMp, 1.0);
  const tauFlowS = domainLx / uChar;
  const stepsPerFlow = Math.max(1, Math.ceil(tauFlowS / dt));

  let autoMult = speedRatio >= 3 ? 3 : speedRatio >= 1 ? 5 : 6;
  if (!createInitialParticles) autoMult += 1;
  if (collideModel !== "none" && domainKn < 0.05) autoMult += 1;

  const targetFlowThroughs =
    flowThroughMultiplier !== undefined && Number.isFinite(flowThroughMultiplier)
      ? Math.min(Math.max(flowThroughMultiplier, 0.5), 50)
      : autoMult;
  // Rarefied flow: gas leaving the wall moves at the wall thermal speed (~430 m/s at 300 K)
  // and needs far longer than a flow-through to fill the region ahead of the body.
  const cWall = Math.sqrt((2.0 * 1.380649e-23 * Math.max(wallTempK, 1)) / meanMassKg);
  const slowReach = Math.min(0.4 * domainLx, atmo.mfp_m > 0 ? 10 * atmo.mfp_m : Infinity);
  const wallGasSteps = flowThroughMultiplier === undefined ? (1.5 * slowReach) / cWall / dt : 0;
  const recTransientSteps = roundUpNiceSteps(
    Math.max(targetFlowThroughs * stepsPerFlow, wallGasSteps)
  );

  // 2. Particle decorrelation -> Sample Every (Nevery for grid sampling)
  const minFinestLen = Math.max(
    dim === 3
      ? Math.min(metrics.finestDx, metrics.finestDy, metrics.finestDz)
      : Math.min(metrics.finestDx, metrics.finestDy),
    1e-9
  );
  const minLv1Len = Math.max(
    dim === 3
      ? Math.min(metrics.lv1Dx, metrics.lv1Dy, metrics.lv1Dz)
      : Math.min(metrics.lv1Dx, metrics.lv1Dy),
    1e-9
  );
  const repCellLen = Math.sqrt(minFinestLen * minLv1Len);
  const tauCellS = (2.0 * repCellLen) / Math.max(vMag + cMp, 1.0);
  const tauCollS =
    collideModel !== "none" && atmo.mfp_m > 0
      ? atmo.mfp_m / Math.max(cMean, 1.0)
      : null;

  let tauDecorrS = tauCellS;
  let corrDriver: "cell_transit" | "collision" = "cell_transit";
  if (tauCollS !== null && tauCollS < tauCellS) {
    tauDecorrS = tauCollS;
    corrDriver = "collision";
  }
  const corrSteps = Math.min(50, Math.max(1, Math.ceil(tauDecorrS / dt)));
  const recSampleEvery = corrSteps;

  // 3. Statistical scatter (coupled with fnum via finest-cell PPC) -> Sample Steps
  const safeTargetPct = Math.min(
    Math.max(Number.isFinite(targetScatterPct) ? targetScatterPct : 1.0, 0.1),
    20
  );
  const targetEps = safeTargetPct / 100.0;
  const effPpc = Math.max(atmo.ppc_finest, 0.2);
  const reqIndepByScatter = Math.min(
    20000,
    Math.max(500, Math.ceil(1.0 / (targetEps * targetEps * effPpc)))
  );
  const reqIndepByFlow = Math.max(1, Math.ceil(stepsPerFlow / recSampleEvery));
  const recIndepSamples = Math.max(reqIndepByScatter, reqIndepByFlow);
  const sampleLimitedBy: "scatter" | "flow_through" =
    reqIndepByFlow > reqIndepByScatter ? "flow_through" : "scatter";
  const recSampleSteps = recIndepSamples * recSampleEvery;

  // 4. Stats Interval -> ~80 log rows across total run (clean 1-2-5 step, >= 10 rows for Log Dashboard CV%)
  const recTotalSteps = recTransientSteps + recSampleSteps;
  const maxStatsForMinRows = Math.max(1, Math.floor(recTotalSteps / 20));
  const recStatsInterval = Math.min(maxStatsForMinRows, roundTo125(recTotalSteps / 80));

  const recFlowThroughs = (recTransientSteps * dt) / Math.max(tauFlowS, 1e-18);
  const recScatterPct = 100.0 / Math.sqrt(effPpc * recIndepSamples);
  const recLogRows = recTotalSteps > 0 ? Math.floor(recTotalSteps / recStatsInterval) + 1 : 0;

  // Real-time diagnostics for current SimConfig values
  const currTrans = Math.max(0, Math.round(currentSim.transientSteps || 0));
  const currSample = Math.max(0, Math.round(currentSim.sampleSteps || 0));
  const currEvery = Math.max(1, Math.round(currentSim.sampleEvery || 1));
  const currStats = Math.max(1, Math.round(currentSim.statsInterval || 1));

  const currentFlowThroughs = (currTrans * dt) / Math.max(tauFlowS, 1e-18);
  const currentNrepeat =
    currSample > 0
      ? Math.max(1, Math.floor(Math.max(currSample, currEvery) / currEvery))
      : 0;
  const currentNfreq = currSample > 0 ? currEvery * currentNrepeat : 0;
  const currentEffIndepSamples =
    currSample > 0 ? currentNfreq / Math.max(currEvery, corrSteps) : 0;
  const currentScatterPct =
    currentEffIndepSamples > 0
      ? 100.0 / Math.sqrt(effPpc * currentEffIndepSamples)
      : Number.POSITIVE_INFINITY;
  const currentVelScatterPct =
    vMag > 0 && currentEffIndepSamples > 0
      ? currentScatterPct / (Math.SQRT2 * Math.max(speedRatio, 1e-6))
      : null;
  const currentSampleFlowThroughs =
    (currentNfreq * dt) / Math.max(tauFlowS, 1e-18);
  const currTotalSteps = currTrans + currentNfreq;
  const currentLogRows =
    currTotalSteps > 0 ? Math.floor(currTotalSteps / currStats) + 1 : 0;

  const warnings: StepDiagnosticWarning[] = [];

  let transientStatus: "ok" | "warn" | "error" = "ok";
  if (currTrans === 0) {
    transientStatus = "error";
    warnings.push({
      level: "error",
      text: "Transient Steps is 0: sampling starts before steady-state flow develops.",
    });
  } else if (currentFlowThroughs < 2.0) {
    transientStatus = "error";
    warnings.push({
      level: "error",
      text: `Transient covers only ${currentFlowThroughs.toFixed(1)}× flow-through (< 2×): flow is likely still transient.`,
    });
  } else if (currentFlowThroughs < 3.0) {
    transientStatus = "warn";
    warnings.push({
      level: "warn",
      text: `Transient covers ${currentFlowThroughs.toFixed(1)}× flow-through (< 3×): shock/wake may still be settling.`,
    });
  }

  let correlationStatus: "ok" | "warn" = "ok";
  if (currSample > 0) {
    if (currEvery < corrSteps) {
      correlationStatus = "warn";
      warnings.push({
        level: "warn",
        text: `Sample Every (${currEvery}) < decorrelation (~${corrSteps} steps): consecutive grid samples are correlated.`,
      });
    } else if (currEvery > Math.max(corrSteps * 3, corrSteps + 10)) {
      correlationStatus = "warn";
      warnings.push({
        level: "warn",
        text: `Sample Every (${currEvery}) >> decorrelation (~${corrSteps} steps): under-sampling independent states.`,
      });
    }
  }

  let scatterStatus: "ok" | "warn" | "error" = "ok";
  if (currSample === 0) {
    scatterStatus = "warn";
    warnings.push({
      level: "warn",
      text: "Sample Steps is 0: steady-state sampling is disabled.",
    });
  } else if (currentScatterPct > Math.max(safeTargetPct * 2.0, 3.0)) {
    scatterStatus = "error";
    warnings.push({
      level: "error",
      text: `Est. density scatter (~${currentScatterPct.toFixed(2)}%) exceeds 2× target (${safeTargetPct}%).`,
    });
  } else if (currentScatterPct > safeTargetPct * 1.15) {
    scatterStatus = "warn";
    warnings.push({
      level: "warn",
      text: `Est. density scatter (~${currentScatterPct.toFixed(2)}%) is above target (${safeTargetPct}%).`,
    });
  }

  if (currSample > 0 && currentNfreq !== currSample) {
    warnings.push({
      level: "info",
      text: `Sample Steps (${currSample}) aligns to Nfreq=${currentNfreq} (${currEvery}×${currentNrepeat}) in in.sparta.`,
    });
  }

  if (
    vMag > 0 &&
    speedRatio < 1.0 &&
    currentVelScatterPct !== null &&
    currentVelScatterPct > safeTargetPct * 2.0
  ) {
    warnings.push({
      level: "info",
      text: `Low-speed flow (S=${speedRatio.toFixed(2)}): bulk velocity scatter (~${currentVelScatterPct.toFixed(1)}%) requires more samples than density.`,
    });
  }

  let statsStatus: "ok" | "warn" = "ok";
  if (currTotalSteps > 0 && currentLogRows < 10) {
    statsStatus = "warn";
    warnings.push({
      level: "warn",
      text: `Stats Interval (${currStats}) produces only ~${currentLogRows} log rows (< 10 needed for Log Dashboard CV%).`,
    });
  } else if (currentLogRows > 1000) {
    statsStatus = "warn";
    warnings.push({
      level: "warn",
      text: `Stats Interval (${currStats}) produces ~${currentLogRows.toLocaleString()} log rows (recommended: ${recStatsInterval}).`,
    });
  }

  return {
    cMp,
    cMean,
    speedRatio,
    domainKn,
    targetFlowThroughs,
    tauFlowS,
    stepsPerFlow,
    tauCellS,
    tauCollS,
    corrSteps,
    corrDriver,
    recTransientSteps,
    recSampleEvery,
    recSampleSteps,
    recStatsInterval,
    recIndepSamples,
    recFlowThroughs,
    recScatterPct,
    recLogRows,
    sampleLimitedBy,
    currentFlowThroughs,
    currentNrepeat,
    currentNfreq,
    currentEffIndepSamples,
    currentScatterPct,
    currentVelScatterPct,
    currentSampleFlowThroughs,
    currentLogRows,
    transientStatus,
    correlationStatus,
    scatterStatus,
    statsStatus,
    warnings,
  };
}

const SPECIES_MOLAR_MASS: Record<string, number> = {
  N2: 28.0134,
  O2: 31.9988,
  O: 15.9994,
  He: 4.002602,
  H: 1.00794,
  Ar: 39.948,
  N: 14.0067,
  NO: 30.0061,
};

// Reference table (0–1000 km) approximating US Standard Atmosphere 1976 / moderate NRLMSIS
const FALLBACK_ATMO_TABLE: Array<{
  altKm: number;
  tempK: number;
  nrhoM3: number;
  rhoKgM3: number;
  fracs: Record<string, number>;
}> = [
  { altKm: 0, tempK: 288.15, nrhoM3: 2.55e25, rhoKgM3: 1.225, fracs: { N2: 0.78084, O2: 0.20948, Ar: 0.00934, He: 0.000005 } },
  { altKm: 20, tempK: 216.65, nrhoM3: 1.85e24, rhoKgM3: 8.89e-2, fracs: { N2: 0.78084, O2: 0.20948, Ar: 0.00934, He: 0.000005 } },
  { altKm: 40, tempK: 250.35, nrhoM3: 8.31e22, rhoKgM3: 4.00e-3, fracs: { N2: 0.78084, O2: 0.20948, Ar: 0.00934, He: 0.000005 } },
  { altKm: 60, tempK: 247.0, nrhoM3: 6.45e21, rhoKgM3: 3.10e-4, fracs: { N2: 0.7808, O2: 0.2095, Ar: 0.0093, O: 0.0002, He: 0.0001 } },
  { altKm: 80, tempK: 198.6, nrhoM3: 3.84e20, rhoKgM3: 1.85e-5, fracs: { N2: 0.7808, O2: 0.2095, Ar: 0.0093, O: 0.0003, He: 0.0001 } },
  { altKm: 100, tempK: 180.1, nrhoM3: 1.32e19, rhoKgM3: 6.23e-7, fracs: { N2: 0.763, O2: 0.188, O: 0.045, Ar: 0.004, He: 0.00001 } },
  { altKm: 120, tempK: 360.0, nrhoM3: 5.10e17, rhoKgM3: 2.22e-8, fracs: { N2: 0.70, O2: 0.08, O: 0.215, Ar: 0.004, He: 0.001 } },
  { altKm: 150, tempK: 650.0, nrhoM3: 5.50e16, rhoKgM3: 2.10e-9, fracs: { N2: 0.54, O2: 0.04, O: 0.415, Ar: 0.001, He: 0.004 } },
  { altKm: 200, tempK: 850.0, nrhoM3: 8.60e15, rhoKgM3: 2.85e-10, fracs: { N2: 0.30, O2: 0.012, O: 0.678, He: 0.009, Ar: 0.0003 } },
  { altKm: 250, tempK: 940.0, nrhoM3: 2.50e15, rhoKgM3: 7.20e-11, fracs: { N2: 0.14, O2: 0.004, O: 0.835, He: 0.020, H: 0.001 } },
  { altKm: 300, tempK: 976.0, nrhoM3: 6.50e14, rhoKgM3: 1.92e-11, fracs: { O: 0.865, N2: 0.095, He: 0.036, O2: 0.002, H: 0.002 } },
  { altKm: 400, tempK: 995.8, nrhoM3: 1.07e14, rhoKgM3: 2.80e-12, fracs: { O: 0.875, He: 0.098, N2: 0.022, H: 0.004, O2: 0.0005 } },
  { altKm: 500, tempK: 999.2, nrhoM3: 2.32e13, rhoKgM3: 5.56e-13, fracs: { O: 0.847, He: 0.138, N2: 0.011, H: 0.0035, O2: 0.0002 } },
  { altKm: 1000, tempK: 1000.0, nrhoM3: 5.44e11, rhoKgM3: 3.57e-15, fracs: { He: 0.890, H: 0.091, O: 0.019 } },
];

export function estimateFallbackAtmosphere(params: {
  dim: Dimension;
  altitudeKm: number;
  velocityMs: number;
  selectedSpecies: string[];
  minMoleFraction: number;
  domainVolume: number;
  lv1CellVol: number;
  finestDx: number;
  finestDy: number;
  finestDz: number;
  estTotalCells: number;
  targetPpc: number;
  fnumMode: FnumMode;
  maxParticles: number;
  isAxisym?: boolean;
}): AtmoResult {
  const {
    dim,
    altitudeKm,
    velocityMs,
    selectedSpecies,
    minMoleFraction,
    domainVolume,
    lv1CellVol,
    finestDx,
    finestDy,
    finestDz,
    estTotalCells,
    targetPpc,
    fnumMode,
    maxParticles,
    isAxisym = false,
  } = params;

  const alt = Math.max(0, Math.min(1000, altitudeKm));
  let lo = FALLBACK_ATMO_TABLE[0];
  let hi = FALLBACK_ATMO_TABLE[FALLBACK_ATMO_TABLE.length - 1];
  for (let i = 0; i < FALLBACK_ATMO_TABLE.length - 1; i++) {
    if (alt >= FALLBACK_ATMO_TABLE[i].altKm && alt <= FALLBACK_ATMO_TABLE[i + 1].altKm) {
      lo = FALLBACK_ATMO_TABLE[i];
      hi = FALLBACK_ATMO_TABLE[i + 1];
      break;
    }
  }
  const t = hi.altKm === lo.altKm ? 0 : (alt - lo.altKm) / (hi.altKm - lo.altKm);
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const logLerp = (a: number, b: number) => Math.exp(lerp(Math.log(Math.max(a, 1e-30)), Math.log(Math.max(b, 1e-30))));

  const tempK = lerp(lo.tempK, hi.tempK);
  const nrhoBase = logLerp(lo.nrhoM3, hi.nrhoM3);
  const rho = logLerp(lo.rhoKgM3, hi.rhoKgM3);

  const active: Record<string, number> = {};
  for (const sp of selectedSpecies) {
    const f = lerp(lo.fracs[sp] ?? 0, hi.fracs[sp] ?? 0);
    if (f > 0) active[sp] = f;
  }
  const rawTotal = Object.values(active).reduce((acc, v) => acc + v, 0);
  const filtered: Record<string, number> = {};
  if (rawTotal > 0) {
    for (const [sp, val] of Object.entries(active)) {
      if (val / rawTotal >= minMoleFraction) filtered[sp] = val;
    }
  }
  if (Object.keys(filtered).length === 0) {
    const keys = Object.keys(active);
    if (keys.length > 0) {
      const top = keys.reduce((a, b) => (active[a] >= active[b] ? a : b));
      filtered[top] = active[top];
    } else {
      filtered.N2 = 0.78;
      filtered.O2 = 0.22;
    }
  }
  const sumFiltered = Object.values(filtered).reduce((acc, v) => acc + v, 0);
  const moleFractions: Record<string, number> = {};
  for (const [sp, val] of Object.entries(filtered)) {
    moleFractions[sp] = val / sumFiltered;
  }
  const weightedM: Record<string, number> = {};
  let meanMolarMass = 0;
  for (const [sp, mf] of Object.entries(moleFractions)) {
    const wm = mf * (SPECIES_MOLAR_MASS[sp] ?? 28.9647);
    weightedM[sp] = wm;
    meanMolarMass += wm;
  }
  if (meanMolarMass <= 0) meanMolarMass = 28.9647;
  const massFractions: Record<string, number> = {};
  for (const [sp, wm] of Object.entries(weightedM)) {
    massFractions[sp] = wm / meanMolarMass;
  }

  const totalNrho = nrhoBase;
  const dRef = 4.17e-10;
  const tRef = 273.0;
  const omega = 0.77;
  const dEffSq = dRef * dRef * Math.pow(tRef / Math.max(tempK, 1.0), omega - 0.5);
  const mfpM = totalNrho > 0 ? 1.0 / (Math.SQRT2 * Math.PI * dEffSq * totalNrho) : 0.0;

  const recDx = mfpM / 3.0;
  const minCellLen = Math.max(
    dim === 3 ? Math.min(finestDx, finestDy, finestDz) : Math.min(finestDx, finestDy),
    1e-9
  );
  const meanMassKg = (meanMolarMass * 1e-3) / 6.02214076e23;
  const cMp = Math.sqrt((2.0 * 1.380649e-23 * Math.max(tempK, 1.0)) / Math.max(meanMassKg, 1e-30));
  const dtCfl = minCellLen / Math.max(velocityMs + cMp, 1.0);
  const dtColl = mfpM / Math.max(cMp, 1.0) / 3.0;
  const recDt = Math.min(dtCfl, dtColl);

  const finestVol = Math.max(finestDx * finestDy * (dim === 3 ? finestDz : 1.0), 1e-24);

  // Axisymmetric: uniform modes use `weight cell radius/only` (w = r), so
  // N_cell = n * 2*pi*r*dA / (fnum * r) = n * 2*pi*dA / fnum.
  const swept = dim === 2 && isAxisym ? 2.0 * Math.PI : 1.0;
  let fnum = 0;
  let estParticles = 0;
  let ppcFinest = 0;
  let ppcCoarsest = 0;

  if (fnumMode === "weight_volume") {
    fnum = totalNrho / Math.max(targetPpc, 1);
    estParticles = estTotalCells * targetPpc;
    ppcFinest = targetPpc;
    ppcCoarsest = targetPpc;
  } else if (fnumMode === "uniform_finest") {
    fnum = (totalNrho * swept * finestVol) / Math.max(targetPpc, 1);
    estParticles = (totalNrho * swept * domainVolume) / Math.max(fnum, 1e-30);
    ppcFinest = targetPpc;
    ppcCoarsest = targetPpc * (lv1CellVol / finestVol);
  } else {
    fnum = (totalNrho * swept * domainVolume) / Math.max(maxParticles, 1);
    estParticles = maxParticles;
    ppcFinest = (totalNrho * swept * finestVol) / Math.max(fnum, 1e-30);
    ppcCoarsest = (totalNrho * swept * lv1CellVol) / Math.max(fnum, 1e-30);
  }

  return {
    rho_kg_m3: rho,
    temp_k: tempK,
    nrho_m3: totalNrho,
    mole_fractions: moleFractions,
    mass_fractions: massFractions,
    mean_molar_mass_g_mol: meanMolarMass,
    model_used: "fallback",
    mfp_m: mfpM,
    rec_dx_m: recDx,
    rec_dt_s: recDt,
    fnum,
    est_particles: Math.round(estParticles),
    est_ram_mb: (estParticles * 120.0) / (1024.0 * 1024.0),
    ppc_finest: ppcFinest,
    ppc_coarsest: ppcCoarsest,
  };
}

export function formatNormalizedFractions(
  fractions: Record<string, number>,
  decimals: number,
  targetSum = 1
): Record<string, string> {
  const entries = Object.entries(fractions);
  const result: Record<string, string> = {};
  if (entries.length === 0) return result;

  const scale = Math.pow(10, decimals);
  const targetUnits = Math.round(targetSum * scale);
  const rawVals = entries.map(([, v]) => (Number.isFinite(v) && v > 0 ? v : 0));
  const rawSum = rawVals.reduce((acc, v) => acc + v, 0);

  if (rawSum <= 0) {
    const zeroStr = (0).toFixed(decimals);
    for (const [key] of entries) result[key] = zeroStr;
    return result;
  }

  const items = entries.map(([key], idx) => {
    const exact = (rawVals[idx] / rawSum) * targetUnits;
    const units = Math.floor(exact);
    return { key, idx, exact, units, rem: exact - units };
  });

  const floorSum = items.reduce((acc, it) => acc + it.units, 0);
  const remainder = targetUnits - floorSum;

  if (remainder > 0) {
    const order = [...items].sort((a, b) => b.rem - a.rem || b.exact - a.exact || a.idx - b.idx);
    for (let i = 0; i < remainder; i++) {
      order[i % order.length].units += 1;
    }
  } else if (remainder < 0) {
    const order = [...items].sort((a, b) => a.rem - b.rem || a.exact - b.exact || a.idx - b.idx);
    let toRemove = -remainder;
    for (const it of order) {
      if (toRemove <= 0) break;
      if (it.units > 0) {
        it.units -= 1;
        toRemove -= 1;
      }
    }
  }

  for (const it of items) {
    result[it.key] = (it.units / scale).toFixed(decimals);
  }
  return result;
}

/** Freestream unit vector for an angle of attack in the chosen plane. */
export function flowDirection(aoaDeg: number, plane: AoaPlane): [number, number, number] {
  const rad = ((Number.isFinite(aoaDeg) ? aoaDeg : 0) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return plane === "xz" ? [c, 0, s] : [c, s, 0];
}

/** Faces the freestream enters through. They must emit, or the inflow is missing. */
export function inflowFaces(dir: [number, number, number]): EmitFace[] {
  const eps = 1e-9;
  const faces: EmitFace[] = [];
  if (dir[0] > eps) faces.push("xlo");
  if (dir[0] < -eps) faces.push("xhi");
  if (dir[1] > eps) faces.push("ylo");
  if (dir[1] < -eps) faces.push("yhi");
  if (dir[2] > eps) faces.push("zlo");
  if (dir[2] < -eps) faces.push("zhi");
  return faces;
}

export function generateSpartaScript(params: {
  dim: Dimension;
  surfFilename: string;
  domainBox: BoxRegion | null;
  refineRegions: BoxRegion[];
  nx: number;
  ny: number;
  nz: number;
  velocity: number;
  aoaDeg?: number;
  aoaPlane?: AoaPlane;
  fnumMode: FnumMode;
  transform: SurfTransform;
  boundary: BoxBoundary;
  wall: WallCondition;
  atmo: AtmoResult | null;
  sim?: SimConfig;
}): string {
  const {
    dim,
    surfFilename,
    domainBox,
    refineRegions,
    nx,
    ny,
    nz,
    velocity,
    aoaDeg = 0,
    aoaPlane = "xy",
    fnumMode,
    transform,
    boundary,
    wall,
    atmo,
    sim = DEFAULT_SIM_CONFIG,
  } = params;

  const effNz = dim === 3 ? nz : 1;
  const isAxisym = dim === 2 && boundary.ylo === "a";
  const flowDir = flowDirection(isAxisym ? 0 : aoaDeg, dim === 3 ? aoaPlane : "xy");
  const bx = formatAxisBoundary(boundary.xlo, boundary.xhi);
  const by = formatAxisBoundary(boundary.ylo, boundary.yhi);
  const bz = dim === 2 ? "p" : formatAxisBoundary(boundary.zlo, boundary.zhi);

  const lines: string[] = [
    `# Generated by Agora (${dim}D${isAxisym ? " Axisymmetric" : ""})`,
    "seed                12345",
    `dimension           ${dim}`,
    // SPARTA default surfmax = 100 stops on fine CAD meshes
    `global              gridcut 0.0 comm/sort yes${dim === 3 ? " surfmax 2000" : ""}`,
    `boundary            ${bx} ${by} ${bz}`,
    "",
  ];

  if (domainBox) {
    const yminVal = isAxisym ? 0.0 : domainBox.ymin;
    const zmin = dim === 3 ? domainBox.zmin.toFixed(6) : "-0.5";
    const zmax = dim === 3 ? domainBox.zmax.toFixed(6) : "0.5";
    lines.push(
      `create_box          ${domainBox.xmin.toFixed(6)} ${domainBox.xmax.toFixed(6)} ` +
        `${yminVal.toFixed(6)} ${domainBox.ymax.toFixed(6)} ${zmin} ${zmax}`
    );
  } else {
    lines.push("# [WARNING] Define create_box first.");
  }

  refineRegions.forEach((r) => {
    const yminVal = isAxisym ? Math.max(0.0, r.ymin) : r.ymin;
    const zmin = dim === 3 ? r.zmin.toFixed(6) : "-0.5";
    const zmax = dim === 3 ? r.zmax.toFixed(6) : "0.5";
    lines.push(
      `region              box_lv${r.level} block ${r.xmin.toFixed(6)} ${r.xmax.toFixed(6)} ` +
        `${yminVal.toFixed(6)} ${r.ymax.toFixed(6)} ${zmin} ${zmax}`
    );
  });

  if (refineRegions.length === 0) {
    lines.push(`create_grid         ${nx} ${ny} ${effNz}`);
  } else {
    const nLevels = refineRegions.length + 1;
    lines.push(`create_grid         ${nx} ${ny} ${effNz} levels ${nLevels} &`);
    refineRegions.forEach((r) => {
      const cz = dim === 3 ? r.cz : 1;
      lines.push(
        `                    region ${r.level} box_lv${r.level} ${r.cx} ${r.cy} ${cz} &`
      );
    });
    lines.push(`                    inside ${sim.regionInside}`);
  }

  if (sim.balanceGrid) {
    lines.push("balance_grid        rcb cell");
  }

  const surfCmdParts = [`read_surf           ${surfFilename}`];
  if (transform.scale !== 1) {
    surfCmdParts.push(`scale ${transform.scale} ${transform.scale} ${dim === 3 ? transform.scale : 1}`);
  }
  if (transform.rotateDeg !== 0) {
    surfCmdParts.push(`origin 0 0 0 rotate ${transform.rotateDeg} 0 0 1`);
  }
  if (transform.invert) {
    surfCmdParts.push("invert");
  }
  if (sim.clipSurf) {
    surfCmdParts.push("clip");
  }
  lines.push("", surfCmdParts.join(" "));

  if (wall.model === "diffuse") {
    lines.push(`surf_collide        1 diffuse ${wall.tempK.toFixed(1)} ${wall.acc.toFixed(3)}`);
  } else if (wall.model === "specular") {
    lines.push("surf_collide        1 specular");
  } else if (wall.model === "cll") {
    lines.push(
      `surf_collide        1 cll ${wall.tempK.toFixed(1)} ${wall.accN.toFixed(3)} ` +
        `${wall.accT.toFixed(3)} ${wall.accRot.toFixed(3)}`
    );
  } else if (wall.model === "vanish") {
    lines.push("surf_collide        1 vanish");
  }
  lines.push("surf_modify         all collide 1", "");

  if (atmo) {
    const spList = Object.keys(atmo.mole_fractions).join(" ");
    lines.push(`species             air.species ${spList}`);
    lines.push(
      `mixture             air ${spList} vstream ${flowDir.map((d) => (velocity * d).toFixed(3)).join(" ")} temp ${atmo.temp_k.toFixed(2)}`
    );
    const formattedFracs = formatNormalizedFractions(atmo.mole_fractions, 6, 1);
    for (const [sp, fracStr] of Object.entries(formattedFracs)) {
      lines.push(`mixture             air ${sp} frac ${fracStr}`);
    }
    lines.push("");
    lines.push(
      `global              nrho ${atmo.nrho_m3.toExponential(4)} fnum ${atmo.fnum.toExponential(4)}`
    );
    if (fnumMode === "weight_volume") {
      // Valid for planar, axisymmetric (swept volume) and 3D: PPC = nrho / fnum
      lines.push("global              weight cell volume");
    } else if (isAxisym) {
      lines.push("global              weight cell radius/only");
    }

    lines.push("");
    if (sim.collideModel === "vss") {
      lines.push("collide             vss air air.vss");
      if (sim.vibrateSmooth) lines.push("collide_modify      vibrate smooth");
      if (sim.nearCollisionPartner) lines.push("collide_modify      nearcp yes 10");
    } else if (sim.collideModel === "vhs") {
      lines.push("collide             vhs air air.vhs");
      if (sim.vibrateSmooth) lines.push("collide_modify      vibrate smooth");
      if (sim.nearCollisionPartner) lines.push("collide_modify      nearcp yes 10");
    } else {
      lines.push("# collide           none (free molecular flow)");
    }

    const validFaces: EmitFace[] =
      dim === 3 ? ["xlo", "xhi", "ylo", "yhi", "zlo", "zhi"] : ["xlo", "xhi", "ylo", "yhi"];
    const wantedFaces = Array.from(new Set<EmitFace>([...sim.emitFaces, ...inflowFaces(flowDir)]));
    const activeOpenFaces = wantedFaces.filter(
      (f) => validFaces.includes(f) && boundary[f] === "o"
    );
    const blocked = inflowFaces(flowDir).filter((f) => boundary[f] !== "o");
    if (blocked.length > 0) {
      lines.push(`# [WARNING] Flow enters through ${blocked.join(", ")} but that boundary is not open (o).`);
    }
    if (activeOpenFaces.length > 0) {
      lines.push(`fix                 in emit/face air ${activeOpenFaces.join(" ")}`);
    } else {
      lines.push("# [WARNING] No open emit/face boundary selected.");
    }

    if (sim.createInitialParticles) {
      lines.push("create_particles    air n 0");
    }

    const statsInterval = Math.max(1, Math.round(sim.statsInterval || 100));
    if (sim.dynamicBalance) {
      const balEvery = Math.max(100, Math.min(1000, statsInterval * 5));
      lines.push(`fix                 fbal balance ${balEvery} 1.1 rcb part`);
    }
    lines.push(
      "",
      `timestep            ${atmo.rec_dt_s.toExponential(3)}`,
      `stats               ${statsInterval}`,
      "stats_style         step cpu np nattempt ncoll nscoll nscheck"
    );

    const transientSteps = Math.max(0, Math.round(sim.transientSteps || 0));
    if (transientSteps > 0) {
      lines.push("", "# Transient flow establishment", `run                 ${transientSteps}`);
    }

    const sampleSteps = Math.max(0, Math.round(sim.sampleSteps || 0));
    if (sampleSteps > 0) {
      const nevery = Math.max(1, Math.round(sim.sampleEvery || 10));
      const nrepeat = Math.max(1, Math.floor(Math.max(sampleSteps, nevery) / nevery));
      const nfreq = nevery * nrepeat;

      lines.push("", "# Steady-state sampling & output");
      if (transientSteps > 0) {
        lines.push("reset_timestep      0");
      }
      if (sim.dumpGrid) {
        const velCols = dim === 3 ? "u v w" : "u v";
        const coordCols = dim === 3 ? "xc yc zc" : "xc yc";
        const use3dSlice = dim === 3 && Boolean(sim.dumpGridSliceOnly) && domainBox !== null;
        if (use3dSlice && domainBox) {
          const zUp = aoaPlane === "xz";
          if (zUp) {
            const y0 = domainBox.ymin <= 0 && domainBox.ymax >= 0 ? 0 : 0.5 * (domainBox.ymin + domainBox.ymax);
            const halfT = Math.max(0.6 * ((domainBox.ymax - domainBox.ymin) / Math.max(ny, 1)), 1e-4);
            lines.push(
              `# 3D center-slice flow dump (X-Z plane at y = ${y0.toFixed(4)}) to keep file size small`,
              `region              slice_mid block ${domainBox.xmin.toFixed(6)} ${domainBox.xmax.toFixed(6)} ${(y0 - halfT).toFixed(6)} ${(y0 + halfT).toFixed(6)} ${domainBox.zmin.toFixed(6)} ${domainBox.zmax.toFixed(6)}`,
              "group               gslice grid region slice_mid center"
            );
          } else {
            const z0 = domainBox.zmin <= 0 && domainBox.zmax >= 0 ? 0 : 0.5 * (domainBox.zmin + domainBox.zmax);
            const halfT = Math.max(0.6 * ((domainBox.zmax - domainBox.zmin) / Math.max(effNz, 1)), 1e-4);
            lines.push(
              `# 3D center-slice flow dump (X-Y plane at z = ${z0.toFixed(4)}) to keep file size small`,
              `region              slice_mid block ${domainBox.xmin.toFixed(6)} ${domainBox.xmax.toFixed(6)} ${domainBox.ymin.toFixed(6)} ${domainBox.ymax.toFixed(6)} ${(z0 - halfT).toFixed(6)} ${(z0 + halfT).toFixed(6)}`,
              "group               gslice grid region slice_mid center"
            );
          }
        }
        const dumpGroup = use3dSlice ? "gslice" : "all";
        lines.push(
          `compute             cgrid grid all air n nrho ${velCols}`,
          "compute             ctherm thermal/grid all air temp press",
          `fix                 fgrid ave/grid all ${nevery} ${nrepeat} ${nfreq} c_cgrid[*] c_ctherm[*]`,
          `dump                dgrid grid ${dumpGroup} ${nfreq} flow.*.dat id ${coordCols} f_fgrid[*]`
        );
      }
      if (sim.dumpSurf) {
        const forceCols = dim === 3 ? "fx fy fz" : "fx fy";
        const surfCoordCols =
          dim === 3
            ? "v1x v1y v1z v2x v2y v2z v3x v3y v3z"
            : "v1x v1y v2x v2y";
        lines.push(
          `compute             csurf surf all air n press ${forceCols} etot`,
          `fix                 fsurf ave/surf all 1 ${nfreq} ${nfreq} c_csurf[*]`,
          `dump                dsurf surf all ${nfreq} surf.*.dat id ${surfCoordCols} f_fsurf[*]`
        );
      }
      lines.push(`run                 ${nfreq}`);
    }
  }

  return lines.join("\n");
}
