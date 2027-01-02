import {
  BoxRegion,
  Dimension,
  SurfData,
  SurfTransform,
  computeTransformedBounds,
} from "./surfParser";

/**
 * Learned grid-discretisation error model (2D planar / axisymmetric / 3D).
 *
 *   err = A * xn^p * Kn^-q * (C/300)^r + B * xb^s
 *   xn, xb = near-body / background cell size divided by the freestream MFP
 *   Kn     = MFP / body length,  C = 0.92 m V^2 / (k Tw)  (wall density-ratio bound)
 *
 * Fitted to 107 SPARTA runs (14 cylinder / sphere conditions, diffuse wall,
 * `collide_modify nearcp yes 10`, PPC 5). Leave-one-condition-out rms error:
 * 1.3 %-points (Cd), 0.9 %-points (total heat). Checked on an unseen capsule
 * down to Kn = 0.005, and in 3D on a sphere (Kn 0.09) and a capsule at 0 and
 * 20 deg incidence (Kn 0.06). It covers integrated Cd / heat load, NOT local peak heat flux.
 */
const MODEL = {
  cd: { A: 0.070888, p: 1.200584, q: -0.137043, r: 0.121169, B: 0.00018033, s: 2.57194 },
  heat: { A: 0.121771, p: 1.458511, q: -0.04655, r: 0.082612, B: 0.00216508, s: 2.105653 },
} as const;

const KB = 1.380649e-23;
const AVOGADRO = 6.02214076e23;
const RANGE = { kn: [0.005, 0.2], velocity: [3000, 8000], wallK: [300, 1500] } as const;
/**
 * `weight cell volume` clones each particle refine^dim times at the refinement
 * boundary. In 3D a 5x box (125 clones) raised the heat-load error from 1.4% to
 * 4.5% at PPC 5, so 3D is limited to 3x on a background no coarser than the MFP.
 */
const CANDIDATES = {
  2: { background: [0.5, 0.75, 1, 1.25, 1.5, 2], refine: [1, 2, 3, 4, 5] },
  3: { background: [0.5, 0.75, 1], refine: [1, 2, 3] },
} as const;
const DEFAULT_MAX_CELLS = { 2: 2_000_000, 3: 5_000_000 } as const;

/** Below this, Np and surface loads fluctuate by several percent from statistics alone. */
const MIN_PARTICLES = 100_000;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export interface GridErrorEstimate {
  cdPct: number;
  heatPct: number;
}

export function estimateGridError(params: {
  nearCellOverMfp: number;
  backgroundCellOverMfp: number;
  kn: number;
  velocityMs: number;
  wallTempK: number;
  meanMolarMass: number;
}): GridErrorEstimate {
  const { nearCellOverMfp: xn, backgroundCellOverMfp: xb, velocityMs, wallTempK } = params;
  const kn = clamp(params.kn, RANGE.kn[0], RANGE.kn[1]);
  const massKg = (Math.max(params.meanMolarMass, 1) * 1e-3) / AVOGADRO;
  const c = (0.92 * massKg * velocityMs * velocityMs) / (KB * Math.max(wallTempK, 1));
  const f = (m: (typeof MODEL)[keyof typeof MODEL]) =>
    100 *
    (m.A * Math.pow(xn, m.p) * Math.pow(kn, -m.q) * Math.pow(Math.max(c, 1) / 300, m.r) +
      m.B * Math.pow(xb, m.s));
  return { cdPct: f(MODEL.cd), heatPct: f(MODEL.heat) };
}

export interface RecommendedGrid {
  nx: number;
  ny: number;
  nz: number;
  refineRegions: BoxRegion[];
  estCells: number;
  /** Target PPC that keeps the whole run above MIN_PARTICLES */
  ppc: number;
  error: GridErrorEstimate;
  /** false when the cell cap prevents reaching the target error */
  meetsTarget: boolean;
  warnings: string[];
}

/** Cheapest background + near-body grid whose predicted error meets the target. */
export function computeRecommendedGrid(params: {
  dim: Dimension;
  domainBox: BoxRegion;
  surfData: SurfData | null;
  transform: SurfTransform;
  isAxisym: boolean;
  mfpM: number;
  velocityMs: number;
  wallTempK: number;
  diffuseWall: boolean;
  meanMolarMass: number;
  targetErrorPct: number;
  maxCells?: number;
}): RecommendedGrid {
  const { dim, domainBox, surfData, transform, isAxisym, targetErrorPct } = params;
  const maxCells = params.maxCells ?? DEFAULT_MAX_CELLS[dim];
  const b = computeTransformedBounds(surfData, transform, dim);
  const height = isAxisym ? 2 * b.ymax : b.ymax - b.ymin;
  const width = dim === 3 ? b.zmax - b.zmin : 0;
  const bodyL = Math.max(b.xmax - b.xmin, height, width, 1e-6);
  // 3D bodies can be slender: scale the near-body margin with the cross-section
  const margin = dim === 3 ? Math.max(height, width, 1e-6) : bodyL;
  const trueMfp = params.mfpM > 0 ? params.mfpM : Infinity;
  const kn = trueMfp / bodyL;
  // At high Kn the grid must still resolve the body, not the MFP
  const mfp = Math.min(trueMfp, 0.1 * bodyL);
  const near: BoxRegion = {
    level: 2,
    // Axisymmetric: SPARTA places inflow particles uniformly in r inside a cell, which
    // piles mass onto the axis when the inflow cells are coarse (nose pressure and heat
    // flux up to 1.4x too high). Refine all the way to the inflow face.
    xmin: isAxisym ? domainBox.xmin : Math.max(domainBox.xmin, b.xmin - 0.25 * margin),
    xmax: Math.min(domainBox.xmax, b.xmax + 0.1 * margin),
    ymin: isAxisym ? 0 : Math.max(domainBox.ymin, b.ymin - 0.35 * margin),
    ymax: Math.min(domainBox.ymax, b.ymax + 0.35 * margin),
    zmin: dim === 3 ? Math.max(domainBox.zmin, b.zmin - 0.35 * margin) : domainBox.zmin,
    zmax: dim === 3 ? Math.min(domainBox.zmax, b.zmax + 0.35 * margin) : domainBox.zmax,
    cx: 1,
    cy: 1,
    cz: 1,
  };
  const lx = Math.max(domainBox.xmax - domainBox.xmin, 1e-9);
  const ly = Math.max(domainBox.ymax - (isAxisym ? 0 : domainBox.ymin), 1e-9);
  const lz = dim === 3 ? Math.max(domainBox.zmax - domainBox.zmin, 1e-9) : 1;
  const domainSize = lx * ly * lz;
  const nearSize =
    Math.max(near.xmax - near.xmin, 0) *
    Math.max(near.ymax - near.ymin, 0) *
    (dim === 3 ? Math.max(near.zmax - near.zmin, 0) : 1);
  const weighted = (refine: number) => domainSize + nearSize * (Math.pow(refine, dim) - 1);

  const evaluate = (dxBg: number, refine: number) => {
    const estCells = weighted(refine) / Math.pow(dxBg, dim);
    const error = estimateGridError({
      nearCellOverMfp: dxBg / refine / mfp,
      backgroundCellOverMfp: dxBg / mfp,
      kn,
      velocityMs: params.velocityMs,
      wallTempK: params.wallTempK,
      meanMolarMass: params.meanMolarMass,
    });
    // particle-steps: cells / dt, with dt proportional to the finest cell
    return { dxBg, refine, estCells, error, worst: Math.max(error.cdPct, error.heatPct), cost: (estCells * refine) / dxBg };
  };

  const all = CANDIDATES[dim].background.flatMap((s) =>
    CANDIDATES[dim].refine.filter((r) => s / r >= 0.25 && s / r <= 2 && !(isAxisym && r === 1)).map((r) =>
      evaluate(s * mfp, r)
    )
  );
  const affordable = all.filter((g) => g.estCells <= maxCells);
  const ok = affordable.filter((g) => g.worst <= targetErrorPct);
  let best;
  if (ok.length > 0) best = ok.reduce((p, g) => (g.cost < p.cost ? g : p));
  else if (affordable.length > 0) best = affordable.reduce((p, g) => (g.worst < p.worst ? g : p));
  else {
    const refine = dim === 3 ? 3 : 4;
    best = evaluate(Math.pow(weighted(refine) / maxCells, 1 / dim), refine);
  }

  const warnings: string[] = [];
  const meetsTarget = best.worst <= targetErrorPct;
  if (!meetsTarget)
    warnings.push(
      `Target ${targetErrorPct}% is not reachable within ${maxCells.toLocaleString()} cells.`
    );
  if (kn < RANGE.kn[0] || kn > RANGE.kn[1])
    warnings.push(`Kn = ${kn.toPrecision(2)} is outside the calibrated range (0.005-0.2).`);
  if (params.velocityMs < RANGE.velocity[0] || params.velocityMs > RANGE.velocity[1])
    warnings.push("Velocity is outside the calibrated range (3-8 km/s).");
  if (!params.diffuseWall) warnings.push("Calibrated for diffuse walls only.");
  else if (params.wallTempK < RANGE.wallK[0] || params.wallTempK > RANGE.wallK[1])
    warnings.push("Wall temperature is outside the calibrated range (300-1500 K).");
  if (best.dxBg / mfp > (dim === 3 ? 1.001 : 2.001)) warnings.push("Cells are coarser than any calibration run.");

  return {
    nx: Math.max(1, Math.ceil(lx / best.dxBg)),
    ny: Math.max(1, Math.ceil(ly / best.dxBg)),
    nz: dim === 3 ? Math.max(1, Math.ceil(lz / best.dxBg)) : 1,
    refineRegions: best.refine > 1 ? [{ ...near, cx: best.refine, cy: best.refine, cz: dim === 3 ? best.refine : 1 }] : [],
    estCells: Math.round(best.estCells),
    ppc: Math.max(10, Math.ceil(MIN_PARTICLES / Math.max(best.estCells, 1))),
    error: best.error,
    meetsTarget,
    warnings,
  };
}
