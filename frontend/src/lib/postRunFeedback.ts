import {
  BoxRegion,
  CollideModel,
  Dimension,
  FnumMode,
  computeGridMetrics,
} from "./surfParser";

export interface DiagnosticConfigContext {
  source: "current" | "uploaded";
  sourceLabel: string;
  dim: Dimension;
  domainBox: BoxRegion | null;
  refineRegions: BoxRegion[];
  nx: number;
  ny: number;
  nz: number;
  estTotalCells: number;
  finestDx: number;
  lv1Dx: number;
  tempK: number;
  velocityMs: number;
  nrhoM3: number;
  fnum: number;
  fnumMode: FnumMode;
  targetPpc: number;
  estParticles: number;
  dtS: number;
  collideModel: CollideModel;
  transientSteps: number;
  sampleSteps: number;
  sampleEvery: number;
  statsInterval: number;
}

export interface ParsedLogResult {
  columns: string[];
  data: Record<string, number>[];
  total_rows: number;
  total_steps: number;
  reset_step: number | null;
  est_steady_step: number | null;
  is_steady: boolean;
  steady_np_mean: number | null;
  steady_np_cv_pct: number | null;
  np_tail_drift_pct: number | null;
  steady_ncoll_mean: number | null;
  steady_ncoll_cv_pct: number | null;
  steady_nattempt_mean: number | null;
  steady_nscoll_mean: number | null;
  coll_per_particle_step: number | null;
  coll_accept_ratio: number | null;
  total_cpu_s: number | null;
}

export interface HotspotBounds {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
  zmin: number;
  zmax: number;
}

export interface ParsedFlowResult {
  timestep: number | null;
  dim: Dimension;
  total_cells: number;
  active_cells: number;
  has_ppc: boolean;
  has_dx_mfp: boolean;
  ppc_min: number | null;
  ppc_p05: number | null;
  ppc_median: number | null;
  ppc_mean: number | null;
  low_ppc_pct: number | null;
  dx_mfp_median: number | null;
  dx_mfp_p95: number | null;
  dx_mfp_max: number | null;
  under_resolved_pct: number | null;
  severe_under_resolved_pct: number | null;
  under_resolved_cells: number;
  hotspot_bounds: HotspotBounds | null;
}

export interface ConfigFeedbackPatch {
  transientSteps?: number;
  sampleSteps?: number;
  sampleEvery?: number;
  statsInterval?: number;
  fnumMode?: FnumMode;
  targetPpc?: number;
  addRefineRegion?: {
    xmin: number;
    xmax: number;
    ymin: number;
    ymax: number;
    zmin: number;
    zmax: number;
    cx: number;
    cy: number;
    cz: number;
  };
}

export interface FeedbackItem {
  id: string;
  category: "convergence" | "particles" | "collision" | "sampling" | "local_grid";
  severity: "error" | "warn" | "info" | "ok";
  title: string;
  summary: string;
  recommendation: string;
  applyLabel?: string;
  patch?: ConfigFeedbackPatch;
  snippet?: string;
}

export interface FeedbackReport {
  items: FeedbackItem[];
  actualAvgPpc: number | null;
  actualEffPpc: number | null;
  estAchievedScatterPct: number | null;
  combinedPatch: ConfigFeedbackPatch | null;
  /** Estimated compute cost multiplier (steps × particles) if combinedPatch is applied */
  combinedComputeMultiplier: number | null;
  actionableCount: number;
}

function roundUpNice(value: number): number {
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

function recommendedStats(totalSteps: number): number {
  const safeTotal = Math.max(1, totalSteps);
  const maxForMinRows = Math.max(1, Math.floor(safeTotal / 20));
  return Math.min(maxForMinRows, roundTo125(safeTotal / 80));
}

/**
 * Parse a SPARTA input script (in.sparta) into a normalized DiagnosticConfigContext.
 */
export function parseSpartaScript(
  content: string,
  filename = "in.sparta"
): DiagnosticConfigContext {
  // Join continuation lines ending with '&'
  const logicalLines: string[] = [];
  let buf = "";
  for (const raw of content.split(/\r?\n/)) {
    const noComment = raw.replace(/#.*$/, "").trim();
    if (!noComment) {
      if (buf) {
        logicalLines.push(buf.trim());
        buf = "";
      }
      continue;
    }
    if (noComment.endsWith("&")) {
      buf += " " + noComment.slice(0, -1).trim();
    } else {
      buf += " " + noComment;
      logicalLines.push(buf.trim());
      buf = "";
    }
  }
  if (buf.trim()) logicalLines.push(buf.trim());

  let dim: Dimension = 2;
  let domainBox: BoxRegion | null = null;
  const regionMap = new Map<
    string,
    { xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number }
  >();
  const refineRegions: BoxRegion[] = [];
  let nx = 50;
  let ny = 50;
  let nz = 1;
  let isAxisym = false;
  let tempK = 200;
  let velocityMs = 7500;
  let nrhoM3 = 1.32e19;
  let fnum = 6.6e17;
  let fnumMode: FnumMode = "uniform_finest";
  let dtS = 1e-6;
  let collideModel: CollideModel = "none";
  let statsInterval = 100;
  let sampleEvery = 10;
  let aveNfreq: number | null = null;
  const runSteps: number[] = [];
  let hasResetTimestep = false;

  for (const line of logicalLines) {
    const p = line.split(/\s+/);
    const cmd = p[0]?.toLowerCase();
    if (!cmd) continue;

    if (cmd === "dimension" && p.length >= 2) {
      dim = Number(p[1]) === 3 ? 3 : 2;
    } else if (cmd === "boundary" && p.length >= 3) {
      if (p[2].startsWith("a")) isAxisym = true;
    } else if (cmd === "create_box" && p.length >= 7) {
      domainBox = {
        level: 1,
        xmin: Number(p[1]),
        xmax: Number(p[2]),
        ymin: Number(p[3]),
        ymax: Number(p[4]),
        zmin: Number(p[5]),
        zmax: Number(p[6]),
        cx: 1,
        cy: 1,
        cz: 1,
      };
    } else if (cmd === "region" && p.length >= 9 && p[2].toLowerCase() === "block") {
      regionMap.set(p[1], {
        xmin: Number(p[3]),
        xmax: Number(p[4]),
        ymin: Number(p[5]),
        ymax: Number(p[6]),
        zmin: Number(p[7]),
        zmax: Number(p[8]),
      });
    } else if (cmd === "create_grid" && p.length >= 4) {
      nx = Math.max(1, Number(p[1]) || 50);
      ny = Math.max(1, Number(p[2]) || 50);
      nz = Math.max(1, Number(p[3]) || 1);
      for (let i = 4; i < p.length; i++) {
        if (p[i].toLowerCase() === "region" && i + 5 < p.length) {
          const lv = Number(p[i + 1]) || refineRegions.length + 2;
          const regId = p[i + 2];
          const cx = Math.max(1, Number(p[i + 3]) || 1);
          const cy = Math.max(1, Number(p[i + 4]) || 1);
          const cz = Math.max(1, Number(p[i + 5]) || 1);
          const coords = regionMap.get(regId);
          if (coords) {
            refineRegions.push({ level: lv, ...coords, cx, cy, cz });
          }
          i += 5;
        }
      }
    } else if (cmd === "mixture") {
      for (let i = 2; i < p.length; i++) {
        const kw = p[i].toLowerCase();
        if (kw === "vstream" && i + 3 < p.length) {
          const vx = Number(p[i + 1]) || 0;
          const vy = Number(p[i + 2]) || 0;
          const vz = Number(p[i + 3]) || 0;
          velocityMs = Math.hypot(vx, vy, vz);
          i += 3;
        } else if (kw === "temp" && i + 1 < p.length) {
          const t = Number(p[i + 1]);
          if (Number.isFinite(t) && t > 0) tempK = t;
          i += 1;
        }
      }
    } else if (cmd === "global") {
      for (let i = 1; i < p.length; i++) {
        const kw = p[i].toLowerCase();
        if (kw === "nrho" && i + 1 < p.length) {
          const v = Number(p[i + 1]);
          if (Number.isFinite(v) && v > 0) nrhoM3 = v;
          i += 1;
        } else if (kw === "fnum" && i + 1 < p.length) {
          const v = Number(p[i + 1]);
          if (Number.isFinite(v) && v > 0) fnum = v;
          i += 1;
        } else if (kw === "weight" && i + 2 < p.length && p[i + 1].toLowerCase() === "cell") {
          const mode = p[i + 2].toLowerCase();
          if (mode === "volume") {
            fnumMode = "weight_volume";
          } else if (mode === "radius/only") {
            fnumMode = "uniform_finest";
          } else if (mode === "radius") {
            fnumMode = "weight_volume";
          }
          i += 2;
        }
      }
    } else if (cmd === "collide" && p.length >= 2) {
      const m = p[1].toLowerCase();
      if (m === "vss" || m === "vhs") collideModel = m;
      else collideModel = "none";
    } else if (cmd === "timestep" && p.length >= 2) {
      const v = Number(p[1]);
      if (Number.isFinite(v) && v > 0) dtS = v;
    } else if (cmd === "stats" && p.length >= 2) {
      const v = Number(p[1]);
      if (Number.isFinite(v) && v >= 1) statsInterval = Math.round(v);
    } else if (cmd === "fix" && p.length >= 7 && p[2].toLowerCase() === "ave/grid") {
      const nev = Number(p[4]);
      const nfreq = Number(p[6]);
      if (Number.isFinite(nev) && nev >= 1) sampleEvery = Math.round(nev);
      if (Number.isFinite(nfreq) && nfreq >= 1) aveNfreq = Math.round(nfreq);
    } else if (cmd === "reset_timestep") {
      hasResetTimestep = true;
    } else if (cmd === "run" && p.length >= 2) {
      const v = Number(p[1]);
      if (Number.isFinite(v) && v >= 0) runSteps.push(Math.round(v));
    }
  }

  let transientSteps = 0;
  let sampleSteps = 0;
  if (runSteps.length >= 2) {
    transientSteps = runSteps[0];
    sampleSteps = runSteps[runSteps.length - 1];
  } else if (runSteps.length === 1) {
    if (aveNfreq !== null && !hasResetTimestep) {
      sampleSteps = runSteps[0];
    } else {
      transientSteps = runSteps[0];
    }
  }
  if (sampleSteps === 0 && aveNfreq !== null) sampleSteps = aveNfreq;

  const metrics = computeGridMetrics(dim, domainBox, refineRegions, nx, ny, nz, isAxisym);
  const finestVol = Math.max(
    metrics.finestDx * metrics.finestDy * (dim === 3 ? metrics.finestDz : 1.0),
    1e-24
  );
  // `weight cell radius/only` (axisymmetric uniform modes): PPC = n * 2*pi*dA / fnum
  const swept = isAxisym ? 2.0 * Math.PI : 1.0;
  const targetPpc =
    fnumMode === "weight_volume"
      ? Math.max(1, Math.round(nrhoM3 / Math.max(fnum, 1e-30)))
      : Math.max(1, Math.round((nrhoM3 * swept * finestVol) / Math.max(fnum, 1e-30)));
  const estParticles =
    fnumMode === "weight_volume"
      ? Math.round(metrics.estTotalCells * targetPpc)
      : Math.round((nrhoM3 * swept * metrics.domainVolume) / Math.max(fnum, 1e-30));

  return {
    source: "uploaded",
    sourceLabel: filename,
    dim,
    domainBox,
    refineRegions,
    nx,
    ny,
    nz,
    estTotalCells: metrics.estTotalCells,
    finestDx: metrics.finestDx,
    lv1Dx: metrics.lv1Dx,
    tempK,
    velocityMs,
    nrhoM3,
    fnum,
    fnumMode,
    targetPpc,
    estParticles,
    dtS,
    collideModel,
    transientSteps,
    sampleSteps,
    sampleEvery,
    statsInterval,
  };
}

function detectSeriesSteadyJS(
  steps: number[],
  vals: number[],
  cvLimitPct = 2.0,
  driftLimitPct = 3.0
): {
  mean: number | null;
  cvPct: number | null;
  driftPct: number | null;
  isSteady: boolean;
  steadyStep: number | null;
} {
  const n = vals.length;
  if (n < 6) {
    const meanV = n > 0 ? vals.reduce((a, b) => a + b, 0) / n : null;
    return { mean: meanV, cvPct: null, driftPct: null, isSteady: false, steadyStep: null };
  }

  // Last 40%: long enough for the slow, correlated fluctuation of small-particle runs
  const tailStart = Math.max(0, Math.min(n - 4, Math.floor(n * 0.6)));
  const tail = vals.slice(tailStart);
  const refMean = tail.reduce((a, b) => a + b, 0) / tail.length;
  if (refMean <= 0) {
    return { mean: refMean, cvPct: 0, driftPct: 0, isSteady: true, steadyStep: steps[0] };
  }

  const refStd = Math.sqrt(
    tail.reduce((acc, x) => acc + (x - refMean) * (x - refMean), 0) / tail.length
  );
  const refCvPct = (refStd / refMean) * 100.0;

  const half = Math.max(1, Math.floor(tail.length / 2));
  const h1 = tail.slice(0, half);
  const h2 = tail.slice(half);
  const h1Mean = h1.reduce((a, b) => a + b, 0) / h1.length;
  const h2Mean = h2.reduce((a, b) => a + b, 0) / Math.max(1, h2.length);
  const driftPct = ((h2Mean - h1Mean) / refMean) * 100.0;

  // Scatter alone is not a trend: more warm-up cannot remove it. Row-to-row noise gives
  // the drift expected by chance; a ramp barely changes it, so real drift still fails.
  let diff2 = 0;
  for (let i = 1; i < tail.length; i++) diff2 += (tail[i] - tail[i - 1]) ** 2;
  const noisePct = (Math.sqrt((0.5 * diff2) / Math.max(1, tail.length - 1)) / refMean) * 100.0;
  const driftTol = Math.max(driftLimitPct, (6.0 * noisePct) / Math.sqrt(tail.length));
  const isSteady = refCvPct <= cvLimitPct && Math.abs(driftPct) <= driftTol;
  if (!isSteady) {
    return { mean: refMean, cvPct: refCvPct, driftPct, isSteady: false, steadyStep: null };
  }

  const win = Math.max(3, Math.min(10, Math.floor(n / 10)));
  const winCvLimit = Math.max(cvLimitPct * 1.25, 2.5);
  const meanTol = Math.min(0.15, Math.max(0.03, (2.0 * refCvPct) / 100.0));
  let steadyIdx = Math.max(0, n - win);

  for (let j = n - win; j >= 0; j--) {
    let segSum = 0;
    for (let k = j; k < j + win; k++) segSum += vals[k];
    const segMean = segSum / win;
    let varSum = 0;
    for (let k = j; k < j + win; k++) {
      const d = vals[k] - segMean;
      varSum += d * d;
    }
    const segStd = Math.sqrt(varSum / win);
    const meanErr = Math.abs(segMean - refMean) / refMean;
    const segCv = (segStd / refMean) * 100.0;
    if (meanErr <= meanTol && segCv <= winCvLimit) {
      steadyIdx = j;
    } else {
      break;
    }
  }

  return {
    mean: refMean,
    cvPct: refCvPct,
    driftPct,
    isSteady: true,
    steadyStep: steps[steadyIdx],
  };
}

/**
 * Client-side fallback log.sparta parser (mirrors backend /api/parse-log).
 */
export function parseSpartaLogText(content: string): ParsedLogResult {
  let headers: string[] = [];
  const allRows: Record<string, number>[] = [];
  let inTable = false;
  let stepOffset = 0;
  let prevRawStep: number | null = null;
  let lastContStep: number | null = null;
  let resetStep: number | null = null;

  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      inTable = false;
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts[0] === "Step" && parts.length >= 2) {
      headers = parts;
      inTable = true;
      continue;
    }
    if (inTable) {
      if (parts.length !== headers.length) {
        inTable = false;
        continue;
      }
      const vals = parts.map(Number);
      if (vals.some((v) => !Number.isFinite(v))) {
        inTable = false;
        continue;
      }
      const row: Record<string, number> = {};
      headers.forEach((h, idx) => {
        row[h] = vals[idx];
      });
      if ("Step" in row) {
        const rawStep = row.Step;
        if (prevRawStep !== null && rawStep < prevRawStep) {
          stepOffset = lastContStep !== null ? lastContStep : 0;
          if (resetStep === null && stepOffset > 0) resetStep = stepOffset;
        }
        const contStep = rawStep + stepOffset;
        prevRawStep = rawStep;
        if (lastContStep !== null && contStep === lastContStep) continue;
        row.Step = contStep;
        lastContStep = contStep;
      }
      allRows.push(row);
    }
  }

  const totalRows = allRows.length;
  const totalSteps = totalRows > 0 && "Step" in allRows[totalRows - 1] ? allRows[totalRows - 1].Step : 0;
  const steps = allRows.map((r, i) => (typeof r.Step === "number" ? r.Step : i));

  const colLookup = new Map<string, string>();
  for (const h of headers) colLookup.set(h.toLowerCase(), h);
  const npCol = colLookup.get("np");
  const ncollCol = colLookup.get("ncoll");
  const nattCol = colLookup.get("nattempt");
  const nscollCol = colLookup.get("nscoll");
  const cpuCol = colLookup.get("cpu");

  let steadyNpMean: number | null = null;
  let steadyNpCv: number | null = null;
  let npTailDrift: number | null = null;
  let isSteady = false;
  let estSteadyStep: number | null = null;

  if (npCol && totalRows >= 6) {
    const res = detectSeriesSteadyJS(
      steps,
      allRows.map((r) => r[npCol]),
      5.0,
      2.0
    );
    steadyNpMean = res.mean;
    steadyNpCv = res.cvPct;
    npTailDrift = res.driftPct;
    isSteady = res.isSteady;
    estSteadyStep = res.steadyStep;
  } else if (npCol && totalRows > 0) {
    steadyNpMean = allRows[totalRows - 1][npCol];
  }

  let steadyNcollMean: number | null = null;
  let steadyNcollCv: number | null = null;
  if (ncollCol && totalRows >= 6) {
    const ncollVals = allRows.map((r) => r[ncollCol]);
    const tailStart = Math.max(0, Math.min(totalRows - 4, Math.floor(totalRows * 0.8)));
    const tailSlice = ncollVals.slice(tailStart);
    const roughMean = tailSlice.reduce((a, b) => a + b, 0) / tailSlice.length;
    const poissonCv = Math.max(3.0, 250.0 / Math.sqrt(Math.max(roughMean, 1.0)));
    const res = detectSeriesSteadyJS(steps, ncollVals, poissonCv, 5.0);
    steadyNcollMean = res.mean;
    steadyNcollCv = res.cvPct;
    if (roughMean > 0) {
      if (isSteady && res.isSteady && estSteadyStep !== null && res.steadyStep !== null) {
        estSteadyStep = Math.max(estSteadyStep, res.steadyStep);
      } else if (isSteady && !res.isSteady && roughMean >= 20) {
        isSteady = false;
        estSteadyStep = null;
      }
    }
  }

  const tailRows =
    totalRows > 0 ? allRows.slice(Math.max(0, Math.min(totalRows - 4, Math.floor(totalRows * 0.8)))) : [];
  const steadyNattemptMean =
    nattCol && tailRows.length > 0
      ? tailRows.reduce((a, r) => a + r[nattCol], 0) / tailRows.length
      : null;
  const steadyNscollMean =
    nscollCol && tailRows.length > 0
      ? tailRows.reduce((a, r) => a + r[nscollCol], 0) / tailRows.length
      : null;
  const totalCpuS = cpuCol && totalRows > 0 ? allRows[totalRows - 1][cpuCol] : null;

  const collPerParticleStep =
    steadyNcollMean !== null && steadyNpMean !== null && steadyNpMean > 0
      ? (2.0 * steadyNcollMean) / steadyNpMean
      : null;
  const collAcceptRatio =
    steadyNcollMean !== null && steadyNattemptMean !== null && steadyNattemptMean > 0
      ? steadyNcollMean / steadyNattemptMean
      : null;

  let chartRows = allRows;
  if (chartRows.length > 500) {
    const stride = Math.floor(chartRows.length / 500);
    const sampled: Record<string, number>[] = [];
    for (let i = 0; i < chartRows.length; i += stride) sampled.push(chartRows[i]);
    sampled.push(chartRows[chartRows.length - 1]);
    chartRows = sampled;
  }

  return {
    columns: headers.filter((h) => h !== "Step"),
    data: chartRows,
    total_rows: totalRows,
    total_steps: totalSteps,
    reset_step: resetStep,
    est_steady_step: estSteadyStep,
    is_steady: isSteady,
    steady_np_mean: steadyNpMean,
    steady_np_cv_pct: steadyNpCv,
    np_tail_drift_pct: npTailDrift,
    steady_ncoll_mean: steadyNcollMean,
    steady_ncoll_cv_pct: steadyNcollCv,
    steady_nattempt_mean: steadyNattemptMean,
    steady_nscoll_mean: steadyNscollMean,
    coll_per_particle_step: collPerParticleStep,
    coll_accept_ratio: collAcceptRatio,
    total_cpu_s: totalCpuS,
  };
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function localCellSizeFromConfig(
  x: number,
  y: number,
  z: number,
  config: DiagnosticConfigContext | null,
  fallbackLen: number
): number {
  if (!config || !config.domainBox) return fallbackLen;
  const box = config.domainBox;
  const dim = config.dim;
  let dx = Math.max(box.xmax - box.xmin, 1e-9) / Math.max(config.nx, 1);
  let dy = Math.max(box.ymax - box.ymin, 1e-9) / Math.max(config.ny, 1);
  let dz = dim === 3 ? Math.max(box.zmax - box.zmin, 1e-9) / Math.max(config.nz, 1) : 1.0;

  for (const reg of config.refineRegions) {
    const insideX = x >= reg.xmin && x <= reg.xmax;
    const insideY = y >= reg.ymin && y <= reg.ymax;
    const insideZ = dim === 2 ? true : z >= reg.zmin && z <= reg.zmax;
    if (insideX && insideY && insideZ) {
      dx /= Math.max(reg.cx, 1);
      dy /= Math.max(reg.cy, 1);
      if (dim === 3) dz /= Math.max(reg.cz, 1);
    }
  }
  return dim === 3 ? Math.min(dx, dy, dz) : Math.min(dx, dy);
}

/**
 * Client-side fallback flow.*.dat parser (mirrors backend /api/parse-flow).
 */
export function parseSpartaFlowText(
  content: string,
  config: DiagnosticConfigContext | null
): ParsedFlowResult {
  const lines = content.split(/\r?\n/);
  let lastCellsIdx = -1;
  let lastTimestep: number | null = null;
  let lastBounds: [number, number][] = [];

  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (s.startsWith("ITEM: TIMESTEP") && i + 1 < lines.length) {
      const v = Number(lines[i + 1].trim());
      if (Number.isFinite(v)) lastTimestep = v;
      i += 1;
    } else if (s.startsWith("ITEM: BOX BOUNDS") && i + 3 < lines.length) {
      const b: [number, number][] = [];
      for (let k = 1; k <= 3; k++) {
        const p = lines[i + k].trim().split(/\s+/);
        if (p.length >= 2) {
          const lo = Number(p[0]);
          const hi = Number(p[1]);
          if (Number.isFinite(lo) && Number.isFinite(hi)) b.push([lo, hi]);
        }
      }
      if (b.length > 0) lastBounds = b;
      i += 3;
    } else if (s.startsWith("ITEM: CELLS")) {
      lastCellsIdx = i;
    }
  }

  if (lastCellsIdx < 0) {
    throw new Error("No 'ITEM: CELLS' section found in flow dump file.");
  }

  const colNames = lines[lastCellsIdx].trim().split(/\s+/).slice(2);
  const colIdx = new Map<string, number>();
  colNames.forEach((c, idx) => colIdx.set(c, idx));

  const xcI = colIdx.get("xc");
  const ycI = colIdx.get("yc");
  const zcI = colIdx.get("zc");
  const xloI = colIdx.get("xlo");
  const xhiI = colIdx.get("xhi");
  const yloI = colIdx.get("ylo");
  const yhiI = colIdx.get("yhi");
  const zloI = colIdx.get("zlo");
  const zhiI = colIdx.get("zhi");

  const is3d = zcI !== undefined || config?.dim === 3;
  const fgridCount = colNames.filter((c) => c.startsWith("f_fgrid[")).length;
  const findCol = (cands: string[]) => {
    for (const c of cands) {
      const idx = colIdx.get(c);
      if (idx !== undefined) return idx;
    }
    return undefined;
  };

  const nI = findCol(["n", "f_fgrid[1]", "c_cgrid[1]"]);
  const nrhoI = findCol(["nrho", "f_fgrid[2]", "c_cgrid[2]"]);
  const tempI = findCol([
    "temp",
    is3d || fgridCount >= 7 ? "f_fgrid[6]" : "f_fgrid[5]",
    "c_ctherm[1]",
  ]);

  const rows: number[][] = [];
  for (let i = lastCellsIdx + 1; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s) continue;
    if (s.startsWith("ITEM:")) break;
    const p = s.split(/\s+/);
    if (p.length < colNames.length) continue;
    const nums = p.slice(0, colNames.length).map(Number);
    if (nums.some((v) => !Number.isFinite(v))) continue;
    rows.push(nums);
  }

  const totalCells = rows.length;
  if (totalCells === 0) {
    throw new Error("No cell rows found in flow dump file.");
  }

  let fallbackLen = config?.finestDx ?? 0;
  if (fallbackLen <= 0 && lastBounds.length >= 2) {
    const lx = Math.max(lastBounds[0][1] - lastBounds[0][0], 1e-9);
    const ly = Math.max(lastBounds[1][1] - lastBounds[1][0], 1e-9);
    if (is3d && lastBounds.length >= 3) {
      const lz = Math.max(lastBounds[2][1] - lastBounds[2][0], 1e-9);
      fallbackLen = Math.cbrt((lx * ly * lz) / Math.max(totalCells, 1));
    } else {
      fallbackLen = Math.sqrt((lx * ly) / Math.max(totalCells, 1));
    }
  }
  if (fallbackLen <= 0) fallbackLen = 0.02;

  const dRef = 4.17e-10;
  const tRef = 273.0;
  const omega = 0.77;
  const fallbackTemp = config?.tempK ?? 200;

  const ppcs: number[] = [];
  const ratios: number[] = [];
  const underCoords: Array<[number, number, number, number]> = [];
  let lowPpcCount = 0;
  let underCount = 0;
  let severeCount = 0;

  for (const row of rows) {
    const nVal = nI !== undefined ? row[nI] : 0;
    const nrhoVal = nrhoI !== undefined ? row[nrhoI] : 0;
    if (nVal <= 0 && nrhoVal <= 0) continue;

    const x =
      xcI !== undefined
        ? row[xcI]
        : xloI !== undefined && xhiI !== undefined
          ? 0.5 * (row[xloI] + row[xhiI])
          : 0;
    const y =
      ycI !== undefined
        ? row[ycI]
        : yloI !== undefined && yhiI !== undefined
          ? 0.5 * (row[yloI] + row[yhiI])
          : 0;
    const z =
      zcI !== undefined
        ? row[zcI]
        : zloI !== undefined && zhiI !== undefined
          ? 0.5 * (row[zloI] + row[zhiI])
          : 0;

    if (nI !== undefined && nVal > 0) {
      ppcs.push(nVal);
      if (nVal < 10) lowPpcCount += 1;
    }

    if (nrhoI !== undefined && nrhoVal > 0) {
      const tLocal = tempI !== undefined && row[tempI] > 1 ? row[tempI] : fallbackTemp;
      const dEffSq = dRef * dRef * Math.pow(tRef / Math.max(tLocal, 1), omega - 0.5);
      const mfpLocal = 1.0 / (Math.SQRT2 * Math.PI * dEffSq * nrhoVal);

      let cellLen: number;
      if (xloI !== undefined && xhiI !== undefined && yloI !== undefined && yhiI !== undefined) {
        const dxC = Math.abs(row[xhiI] - row[xloI]);
        const dyC = Math.abs(row[yhiI] - row[yloI]);
        cellLen =
          is3d && zloI !== undefined && zhiI !== undefined
            ? Math.min(dxC, dyC, Math.abs(row[zhiI] - row[zloI]))
            : Math.min(dxC, dyC);
      } else {
        cellLen = localCellSizeFromConfig(x, y, z, config, fallbackLen);
      }

      const ratio = cellLen / Math.max(mfpLocal, 1e-18);
      ratios.push(ratio);
      if (ratio > 1 / 3) {
        underCount += 1;
        underCoords.push([x, y, z, cellLen]);
      }
      if (ratio > 1.0) severeCount += 1;
    }
  }

  ppcs.sort((a, b) => a - b);
  ratios.sort((a, b) => a - b);

  let hotspotBounds: HotspotBounds | null = null;
  if (underCoords.length > 0) {
    let xmin = Infinity;
    let xmax = -Infinity;
    let ymin = Infinity;
    let ymax = -Infinity;
    let zmin = Infinity;
    let zmax = -Infinity;
    let padC = 0;
    for (const [x, y, z, cl] of underCoords) {
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
      if (y < ymin) ymin = y;
      if (y > ymax) ymax = y;
      if (z < zmin) zmin = z;
      if (z > zmax) zmax = z;
      if (cl > padC) padC = cl;
    }
    const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
    hotspotBounds = {
      xmin: r6(xmin - padC),
      xmax: r6(xmax + padC),
      ymin: r6(ymin - padC),
      ymax: r6(ymax + padC),
      zmin: is3d ? r6(zmin - padC) : -0.5,
      zmax: is3d ? r6(zmax + padC) : 0.5,
    };
  }

  return {
    timestep: lastTimestep,
    dim: is3d ? 3 : 2,
    total_cells: totalCells,
    active_cells: Math.max(ppcs.length, ratios.length),
    has_ppc: ppcs.length > 0,
    has_dx_mfp: ratios.length > 0,
    ppc_min: ppcs.length > 0 ? ppcs[0] : null,
    ppc_p05: ppcs.length > 0 ? percentileSorted(ppcs, 5) : null,
    ppc_median: ppcs.length > 0 ? percentileSorted(ppcs, 50) : null,
    ppc_mean: ppcs.length > 0 ? ppcs.reduce((a, b) => a + b, 0) / ppcs.length : null,
    low_ppc_pct: ppcs.length > 0 ? (lowPpcCount / ppcs.length) * 100 : null,
    dx_mfp_median: ratios.length > 0 ? percentileSorted(ratios, 50) : null,
    dx_mfp_p95: ratios.length > 0 ? percentileSorted(ratios, 95) : null,
    dx_mfp_max: ratios.length > 0 ? ratios[ratios.length - 1] : null,
    under_resolved_pct: ratios.length > 0 ? (underCount / ratios.length) * 100 : null,
    severe_under_resolved_pct: ratios.length > 0 ? (severeCount / ratios.length) * 100 : null,
    under_resolved_cells: underCount,
    hotspot_bounds: hotspotBounds,
  };
}

/**
 * Compare actual log.sparta (+ optional flow.*.dat) outputs against the simulation Config
 * to produce prioritized, actionable calibration feedback and 1-click config patches.
 */
export function analyzePostRunFeedback(params: {
  config: DiagnosticConfigContext;
  log: ParsedLogResult | null;
  flow: ParsedFlowResult | null;
}): FeedbackReport {
  const { config, log, flow } = params;
  const items: FeedbackItem[] = [];
  const combined: ConfigFeedbackPatch = {};
  let hasPatch = false;

  const mergePatch = (patch: ConfigFeedbackPatch) => {
    hasPatch = true;
    Object.assign(combined, patch);
  };

  const cellCount = Math.max(flow?.active_cells || config.estTotalCells, 1);
  const actualAvgPpc =
    log?.steady_np_mean !== null && log?.steady_np_mean !== undefined
      ? log.steady_np_mean / cellCount
      : flow?.ppc_mean ?? null;

  const actualEffPpc =
    flow?.ppc_p05 !== null && flow?.ppc_p05 !== undefined ? flow.ppc_p05 : actualAvgPpc;

  // 1. Steady-state convergence (log.sparta)
  if (log) {
    const cfgTrans = config.transientSteps;
    const cvStr = log.steady_np_cv_pct !== null ? `${log.steady_np_cv_pct.toFixed(2)}%` : "N/A";
    const driftStr =
      log.np_tail_drift_pct !== null
        ? `${log.np_tail_drift_pct >= 0 ? "+" : ""}${log.np_tail_drift_pct.toFixed(2)}%`
        : "N/A";

    // A small run that is already long past its warm-up fluctuates because it has few
    // particles. Extending the warm-up would give the same verdict again.
    const npMean = log.steady_np_mean ?? 0;
    const fluctuationOnly =
      npMean > 0 &&
      npMean < 60_000 &&
      cfgTrans > 0 &&
      log.total_steps > cfgTrans * 3 &&
      (log.steady_np_cv_pct ?? 0) < 5 &&
      Math.abs(log.np_tail_drift_pct ?? 0) < 6 &&
      (!log.is_steady || (log.est_steady_step ?? 0) > cfgTrans * 1.15);

    if (fluctuationOnly) {
      const nextPpc = Math.ceil((Math.max(config.targetPpc, 1) * 100_000) / npMean);
      const patch: ConfigFeedbackPatch = { targetPpc: nextPpc };
      mergePatch(patch);
      items.push({
        id: "steady-noisy",
        category: "convergence",
        severity: "warn",
        title: "Too few particles to judge convergence",
        summary: `Np fluctuates by ${cvStr} (drift ${driftStr}) with only ~${Math.round(npMean).toLocaleString()} particles, long after the warm-up (${cfgTrans.toLocaleString()} steps).`,
        recommendation: `Raise Target PPC to ${nextPpc}. A longer warm-up will not reduce this fluctuation.`,
        applyLabel: `Set Target PPC → ${nextPpc}`,
        patch,
      });
    } else if (!log.is_steady) {
      const nextTrans = roundUpNice(Math.max(cfgTrans * 1.5, log.total_steps * 1.25, 1000));
      const nextStats = recommendedStats(nextTrans + config.sampleSteps);
      const patch: ConfigFeedbackPatch = { transientSteps: nextTrans, statsInterval: nextStats };
      mergePatch(patch);
      items.push({
        id: "steady-not-reached",
        category: "convergence",
        severity: "error",
        title: "Flow has not reached steady-state",
        summary: `Last 40% Np CV is ${cvStr} (tail drift ${driftStr}) over ${log.total_steps.toLocaleString()} steps.`,
        recommendation: `Increase Transient Steps from ${cfgTrans.toLocaleString()} to ${nextTrans.toLocaleString()} before starting sampling.`,
        applyLabel: `Set Transient → ${nextTrans.toLocaleString()}`,
        patch,
      });
    } else if (log.est_steady_step !== null && cfgTrans > 0 && log.est_steady_step > cfgTrans * 1.15) {
      const nextTrans = roundUpNice(log.est_steady_step * 1.2);
      const nextStats = recommendedStats(nextTrans + config.sampleSteps);
      const patch: ConfigFeedbackPatch = { transientSteps: nextTrans, statsInterval: nextStats };
      mergePatch(patch);
      items.push({
        id: "steady-late",
        category: "convergence",
        severity: "warn",
        title: "Transient Steps was shorter than actual warm-up",
        summary: `Np/Ncoll plateaued around step ${Math.round(log.est_steady_step).toLocaleString()}, later than configured Transient (${cfgTrans.toLocaleString()}).`,
        recommendation: `Extend Transient Steps to ${nextTrans.toLocaleString()} (~20% safety margin) so transient data does not contaminate averaged results.`,
        applyLabel: `Set Transient → ${nextTrans.toLocaleString()}`,
        patch,
      });
    } else if (
      log.est_steady_step !== null &&
      cfgTrans > 0 &&
      log.est_steady_step < cfgTrans * 0.5 &&
      cfgTrans - log.est_steady_step >= 500
    ) {
      const nextTrans = roundUpNice(Math.max(log.est_steady_step * 1.35, 300));
      const nextStats = recommendedStats(nextTrans + config.sampleSteps);
      const patch: ConfigFeedbackPatch = { transientSteps: nextTrans, statsInterval: nextStats };
      items.push({
        id: "steady-early",
        category: "convergence",
        severity: "ok",
        title: "Steady-state reached early (runtime can be saved)",
        summary: `Flow stabilized around step ${Math.round(log.est_steady_step).toLocaleString()} (configured Transient: ${cfgTrans.toLocaleString()}, tail CV ${cvStr}).`,
        recommendation: `You can safely shorten Transient Steps to ${nextTrans.toLocaleString()} to reduce run time.`,
        applyLabel: `Trim Transient → ${nextTrans.toLocaleString()}`,
        patch,
      });
    } else {
      items.push({
        id: "steady-ok",
        category: "convergence",
        severity: "ok",
        title: "Steady-state convergence looks good",
        summary: `Np/Ncoll plateaued near step ${Math.round(log.est_steady_step ?? 0).toLocaleString()} (last 40% Np CV = ${cvStr}).`,
        recommendation: `Configured Transient Steps (${cfgTrans.toLocaleString()}) covers the warm-up phase cleanly.`,
      });
    }

    // 2. Actual particle count & mean PPC vs fnum (when flow.*.dat isn't providing local PPC, or alongside it)
    if (actualAvgPpc !== null && !flow?.has_ppc) {
      if (actualAvgPpc < 5) {
        const suggestedPpc = Math.min(50, Math.max(20, Math.ceil(config.targetPpc * (20 / Math.max(actualAvgPpc, 2)))));
        const patch: ConfigFeedbackPatch =
          config.fnumMode !== "weight_volume"
            ? { fnumMode: "weight_volume", targetPpc: 20 }
            : { targetPpc: suggestedPpc };
        mergePatch(patch);
        items.push({
          id: "avg-ppc-low",
          category: "particles",
          severity: actualAvgPpc < 2.5 ? "error" : "warn",
          title: `Low actual particle density (~${actualAvgPpc.toFixed(1)} PPC)`,
          summary: `Steady-state Np (~${Math.round(log.steady_np_mean ?? 0).toLocaleString()}) across ~${cellCount.toLocaleString()} cells is below the DSMC target (≥ 5–10 PPC with nearcp).`,
          recommendation:
            config.fnumMode !== "weight_volume"
              ? "Switch to 'weight cell volume' with Target PPC = 20 to keep cells well-populated without excessive particles."
              : `Increase Target PPC to ${suggestedPpc} (lowering fnum) to reduce statistical scatter and collision bias.`,
          applyLabel:
            config.fnumMode !== "weight_volume"
              ? "Use weight_volume (PPC 20)"
              : `Set Target PPC → ${suggestedPpc}`,
          patch,
        });
      } else {
        items.push({
          id: "avg-ppc-ok",
          category: "particles",
          severity: "ok",
          title: `Actual particle count healthy (~${actualAvgPpc.toFixed(1)} avg PPC)`,
          summary: `Steady-state Np ≈ ${Math.round(log.steady_np_mean ?? 0).toLocaleString()} across ~${cellCount.toLocaleString()} cells.`,
          recommendation: "Current fnum maintains sufficient particles per cell on average. Upload flow.*.dat to inspect local wake/shock PPC.",
        });
      }
    }

    // 3. Collision rate & timestep check
    if (log.coll_per_particle_step !== null && config.collideModel !== "none") {
      const cpps = log.coll_per_particle_step;
      const acceptPct =
        log.coll_accept_ratio !== null ? `${(log.coll_accept_ratio * 100).toFixed(1)}%` : "N/A";
      if (cpps > 0.4) {
        items.push({
          id: "coll-rate-high",
          category: "collision",
          severity: "error",
          title: `High collision fraction per step (${cpps.toFixed(2)} / particle·step)`,
          summary: `On average ${(cpps * 100).toFixed(0)}% of particles collide every timestep (acceptance ${acceptPct}), indicating Δt > τ_coll/3 in compressed regions.`,
          recommendation:
            "Refine the shock/stagnation grid (which also reduces auto Δt) or manually reduce timestep in in.sparta by 2–3×.",
        });
      } else if (log.coll_accept_ratio !== null && log.coll_accept_ratio > 0.5) {
        items.push({
          id: "coll-accept-high",
          category: "collision",
          severity: "warn",
          title: `High collision acceptance ratio (${acceptPct})`,
          summary: `Ncoll / Nattempt = ${acceptPct} (collision fraction ${cpps.toFixed(3)} / particle·step).`,
          recommendation: "Verify timestep and VHS/VSS collision parameters if strong compression occurs.",
        });
      } else {
        items.push({
          id: "coll-rate-ok",
          category: "collision",
          severity: "ok",
          title: "Collision rate & timestep ratio look healthy",
          summary: `Avg ${cpps.toFixed(3)} collisions/particle·step (Ncoll/Nattempt = ${acceptPct}).`,
          recommendation: "Timestep resolves mean collision time well in the domain average.",
        });
      }
    }
  }

  // 4. Local Grid Resolution dx / lambda_local (flow.*.dat)
  if (flow && flow.has_dx_mfp && flow.dx_mfp_p95 !== null && flow.under_resolved_pct !== null) {
    const underPct = flow.under_resolved_pct;
    const severePct = flow.severe_under_resolved_pct ?? 0;
    const adaptSnippet =
      `# Optional dynamic grid adaptation (refine where dx > lambda/3).\n` +
      `# Cells and particles can grow several-fold: watch Np and memory in the log.\n` +
      `compute             clambda lambda/grid c_cgrid[2] c_ctherm[1] N2 kall\n` +
      `fix                 fadapt adapt ${Math.max(100, config.statsInterval * 2)} all refine coarsen value c_clambda[2] 3.0 6.0 combine min thresh less more maxlevel 3`;

    if (severePct > 1.0 || underPct > 10.0) {
      const patch: ConfigFeedbackPatch | undefined = flow.hotspot_bounds
        ? {
            addRefineRegion: {
              ...flow.hotspot_bounds,
              cx: 2,
              cy: 2,
              cz: config.dim === 3 ? 2 : 1,
            },
          }
        : undefined;
      // Reference only: do NOT auto-merge into Apply All, because Tab 1's 3% grid targets
      // integrated force/heat accuracy rather than strict local dx <= lambda/3 everywhere.
      items.push({
        id: "local-dx-mfp",
        category: "local_grid",
        severity: "info",
        title: `Local Δx / λ_local reference: ${underPct.toFixed(1)}% of cells exceed λ_local / 3`,
        summary: `95th percentile Δx/λ_local = ${flow.dx_mfp_p95.toFixed(2)} (max ${(flow.dx_mfp_max ?? 0).toFixed(2)}, ${severePct.toFixed(1)}% exceed 1.0×λ) across ${flow.active_cells.toLocaleString()} active cells.`,
        recommendation:
          "Tab 1's 3% auto-grid already meets integrated Cd/heat targets without strict λ/3 everywhere. Refine locally only if you need peak shock-layer resolution.",
        applyLabel: patch ? "Add 2× Refinement Box (Optional)" : undefined,
        patch,
        snippet: adaptSnippet,
      });
    } else {
      items.push({
        id: "local-dx-mfp-ok",
        category: "local_grid",
        severity: "ok",
        title: "Local Δx / λ_local resolution passes DSMC criteria",
        summary: `${(100 - underPct).toFixed(1)}% of active cells satisfy Δx ≤ λ_local/3 (p95 = ${flow.dx_mfp_p95.toFixed(2)}, max = ${(flow.dx_mfp_max ?? 0).toFixed(2)}).`,
        recommendation: "Current grid resolves local mean free path well even in compressed regions.",
      });
    }
  }

  // 5. Local PPC (flow.*.dat)
  if (flow && flow.has_ppc && flow.ppc_p05 !== null && flow.low_ppc_pct !== null) {
    if (flow.ppc_p05 < 2.5) {
      const targetScale = 12.0 / Math.max(flow.ppc_p05, 1.5);
      const nextPpc = Math.min(60, Math.max(20, Math.round(config.targetPpc * Math.min(targetScale, 3))));
      const patch: ConfigFeedbackPatch =
        config.fnumMode !== "weight_volume"
          ? { fnumMode: "weight_volume", targetPpc: nextPpc }
          : { targetPpc: nextPpc };
      mergePatch(patch);
      items.push({
        id: "local-ppc-low",
        category: "particles",
        severity: flow.ppc_p05 < 1.0 ? "error" : "warn",
        title: `Local wake/rarefied cells have low PPC (p5 = ${flow.ppc_p05.toFixed(1)})`,
        summary: `${flow.low_ppc_pct.toFixed(1)}% of active cells have < 10 particles (median ${(flow.ppc_median ?? 0).toFixed(1)}, min ${(flow.ppc_min ?? 0).toFixed(1)}).`,
        recommendation: `Lower fnum by setting Target PPC → ${nextPpc}${config.fnumMode !== "weight_volume" ? " with weight cell volume" : ""} to stabilize local statistics.`,
        applyLabel: `Set Target PPC → ${nextPpc}`,
        patch,
      });
    } else {
      items.push({
        id: "local-ppc-ok",
        category: "particles",
        severity: "ok",
        title: `Local PPC well-populated (p5 = ${flow.ppc_p05.toFixed(1)}, median = ${(flow.ppc_median ?? 0).toFixed(1)})`,
        summary: `Only ${flow.low_ppc_pct.toFixed(1)}% of active cells fall below 10 particles.`,
        recommendation: "Local particle count is sufficient across both shock and wake regions.",
      });
    }
  }

  // 6. Sampling window & achieved scatter estimate
  let estAchievedScatterPct: number | null = null;
  if (actualEffPpc !== null && actualEffPpc > 0) {
    const sampleEvery = Math.max(1, config.sampleEvery);
    const postSteadySteps = log
      ? log.reset_step !== null
        ? Math.max(0, log.total_steps - Math.max(log.reset_step, log.est_steady_step ?? log.reset_step))
        : Math.max(0, log.total_steps - (log.est_steady_step ?? config.transientSteps))
      : config.sampleSteps;
    const sampledSteps = postSteadySteps > 0 ? postSteadySteps : config.sampleSteps;
    const effSamples = Math.max(1, sampledSteps / sampleEvery);
    estAchievedScatterPct = 100.0 / Math.sqrt(Math.max(actualEffPpc, 0.2) * effSamples);

    if (estAchievedScatterPct > 1.5) {
      const reqSamples = Math.min(20000, Math.ceil(1.0 / (0.01 * 0.01 * Math.max(actualEffPpc, 0.5))));
      const nextSample = reqSamples * sampleEvery;
      const nextTrans = combined.transientSteps ?? config.transientSteps;
      const nextStats = recommendedStats(nextTrans + nextSample);
      const patch: ConfigFeedbackPatch = { sampleSteps: nextSample, statsInterval: nextStats };
      mergePatch(patch);
      items.push({
        id: "sampling-noisy",
        category: "sampling",
        severity: estAchievedScatterPct > 3.0 ? "error" : "warn",
        title: `Estimated local noise is ~${estAchievedScatterPct.toFixed(2)}% (target ≤ 1%)`,
        summary: `Based on effective PPC (${actualEffPpc.toFixed(1)}) over ~${Math.round(sampledSteps).toLocaleString()} post-steady steps (Every ${sampleEvery}).`,
        recommendation: `Increase Sample Steps to ${nextSample.toLocaleString()} (or increase Target PPC) to bring noise down near 1%.`,
        applyLabel: `Set Sample → ${nextSample.toLocaleString()}`,
        patch,
      });
    } else {
      items.push({
        id: "sampling-ok",
        category: "sampling",
        severity: "ok",
        title: `Sampling noise looks solid (~${estAchievedScatterPct.toFixed(2)}%)`,
        summary: `Effective PPC (${actualEffPpc.toFixed(1)}) across ~${Math.round(sampledSteps).toLocaleString()} steady steps gives low statistical scatter.`,
        recommendation: "No increase in Sample Steps needed.",
      });
    }
  }

  const order: Record<FeedbackItem["severity"], number> = { error: 0, warn: 1, info: 2, ok: 3 };
  items.sort((a, b) => order[a.severity] - order[b.severity]);

  const actionableCount = items.filter(
    (it) => it.patch && (it.severity === "error" || it.severity === "warn")
  ).length;

  let combinedComputeMultiplier: number | null = null;
  if (hasPatch) {
    const oldSteps = Math.max(config.transientSteps + config.sampleSteps, 1);
    const nextSteps = Math.max(
      (combined.transientSteps ?? config.transientSteps) +
        (combined.sampleSteps ?? config.sampleSteps),
      1
    );
    const stepRatio = nextSteps / oldSteps;
    const oldPpc = Math.max(config.targetPpc, 1);
    const nextPpc = Math.max(combined.targetPpc ?? config.targetPpc, 1);
    const ppcRatio = nextPpc / oldPpc;
    const mult = stepRatio * ppcRatio;
    if (Number.isFinite(mult) && mult > 0) {
      combinedComputeMultiplier = mult;
    }
  }

  return {
    items,
    actualAvgPpc,
    actualEffPpc,
    estAchievedScatterPct,
    combinedPatch: hasPatch ? combined : null,
    combinedComputeMultiplier,
    actionableCount,
  };
}
