import { AoaPlane, Dimension } from "./surfParser";

export interface SurfDumpTimestep {
  timestep: number;
  numSurfs: number;
  columns: string[];
  rows: number[][];
}

export interface ParsedSurfDump {
  filename: string;
  dim: Dimension;
  timesteps: SurfDumpTimestep[];
}

export interface SurfColumnMapping {
  idCol: number | null;
  fxCol: number | null;
  fyCol: number | null;
  fzCol: number | null;
  pressCol: number | null;
  heatCol: number | null;
  countCol: number | null;
}

export interface ScriptFreestream {
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  aoaDeg: number;
  aoaPlane: AoaPlane;
  meanMolarMassGmol: number;
}

const SCRIPT_MOLAR_MASS: Record<string, number> = {
  N2: 28.0134, O2: 31.9988, O: 15.9994, N: 14.0067, NO: 30.0061, Ar: 39.948, He: 4.0026, H: 1.00794,
};

/** Freestream state of the in.sparta that produced a dump, so results survive a page reload. */
export function parseScriptFreestream(text: string): ScriptFreestream | null {
  let v: [number, number, number] | null = null;
  let nrho = 0;
  let isAxisym = false;
  const frac: Record<string, number> = {};
  for (const raw of text.split(/\r?\n/)) {
    const p = raw.split("#")[0].trim().split(/\s+/);
    if (p[0] === "boundary") isAxisym = (p[2] ?? "").startsWith("a");
    const iv = p.indexOf("vstream");
    if (p[0] === "mixture" && iv > 0) v = [Number(p[iv + 1]), Number(p[iv + 2]), Number(p[iv + 3])];
    const jf = p.indexOf("frac");
    if (p[0] === "mixture" && jf === 3) frac[p[2]] = Number(p[4]);
    const ir = p.indexOf("nrho");
    if (p[0] === "global" && ir > 0) nrho = Number(p[ir + 1]);
  }
  const names = Object.keys(frac);
  if (!v || !v.every(Number.isFinite) || !(nrho > 0) || names.length === 0) return null;
  if (names.some((n) => SCRIPT_MOLAR_MASS[n] === undefined)) return null;
  const sum = names.reduce((s, n) => s + frac[n], 0);
  const mol = names.reduce((s, n) => s + frac[n] * SCRIPT_MOLAR_MASS[n], 0) / sum;
  const speed = Number(Math.hypot(...v).toFixed(2));
  const zUp = Math.abs(v[2]) > Math.abs(v[1]);
  if (!(speed > 0) || !(mol > 0)) return null;
  return {
    isAxisym,
    rhoKgM3: (nrho * mol * 1e-3) / 6.02214076e23,
    velocityMs: speed,
    aoaDeg: Number(((Math.atan2(zUp ? v[2] : v[1], v[0]) * 180) / Math.PI).toFixed(3)),
    aoaPlane: zUp ? "xz" : "xy",
    meanMolarMassGmol: Number(mol.toFixed(3)),
  };
}

export interface AeroInputs {
  dim: Dimension;
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  aoaDeg: number;
  /** Plane containing the freestream; default "xy" */
  aoaPlane?: AoaPlane;
  refArea: number;
  refLength: number;
  refSpan: number;
  momentOrigin: [number, number, number];
  forceIsPerArea: boolean;
  symmetryFactor: 1 | 2;
}

export interface SurfElementMetrics {
  id: number;
  cx: number;
  cy: number;
  cz: number;
  thetaDeg: number;
  area: number;
  fx: number;
  fy: number;
  fz: number;
  mx: number;
  my: number;
  mz: number;
  press: number | null;
  cp: number | null;
  heatFlux: number | null;
  stanton: number | null;
  hits: number | null;
}

export interface AeroSummary {
  qInf: number;
  fxTotal: number;
  fyTotal: number;
  fzTotal: number;
  dragN: number;
  liftN: number;
  sideN: number;
  rollMomentNm: number;  // Mx (about X-axis)
  yawMomentNm: number;   // My (about Y-axis, vertical)
  pitchMomentNm: number; // Mz (about Z-axis, spanwise)
  cd: number;
  cl: number;
  cy: number;
  cmRoll: number;  // C_Mx = Mx / (q * S * b_ref)
  cmYaw: number;   // C_My = My / (q * S * b_ref)
  cmPitch: number; // C_Mz = Mz / (q * S * L_ref)
  cm: number;      // Alias for cmPitch
  lOverD: number | null;
  peakPressPa: number | null;
  peakCp: number | null;
  peakHeatWm2: number | null;
  totalHeatW: number | null;
  peakStanton: number | null;
  totalWettedArea: number;
  totalHits: number | null;
  elementCount: number;
  centroid: [number, number, number];
  bounds: {
    xmin: number;
    xmax: number;
    ymin: number;
    ymax: number;
    zmin: number;
    zmax: number;
  };
  autoRefAreaFrontal: number;
  autoRefAreaAxisym: number;
  autoRefAreaChord: number;
  autoRefLength: number;
  autoRefSpan: number;
  elements: SurfElementMetrics[];
}

function detectDimFromColumns(columns: string[]): Dimension {
  const lower = new Set(columns.map((c) => c.toLowerCase()));
  if (lower.has("v3x") || lower.has("v1z") || lower.has("cz") || lower.has("fz")) {
    return 3;
  }
  return 2;
}

/**
 * Parses a SPARTA `dump surf` file (supporting multiple timesteps) or a generic
 * headered tabular CSV/whitespace surface result file.
 */
export function parseSpartaSurfDump(content: string, filename: string): ParsedSurfDump {
  const rawLines = content.split(/\r?\n/);
  const timesteps: SurfDumpTimestep[] = [];

  let i = 0;
  let foundSpartaHeader = false;

  while (i < rawLines.length) {
    const line = rawLines[i].trim();
    if (line.startsWith("ITEM: TIMESTEP")) {
      foundSpartaHeader = true;
      const stepLine = (rawLines[i + 1] ?? "0").trim();
      const timestep = Number.parseInt(stepLine, 10) || 0;
      i += 2;

      let numSurfs = 0;
      let columns: string[] = [];
      const rows: number[][] = [];

      while (i < rawLines.length) {
        const cur = rawLines[i].trim();
        if (cur.startsWith("ITEM: TIMESTEP")) break;

        if (cur.startsWith("ITEM: NUMBER OF SURFS")) {
          numSurfs = Number.parseInt((rawLines[i + 1] ?? "0").trim(), 10) || 0;
          i += 2;
          continue;
        }
        if (cur.startsWith("ITEM: BOX BOUNDS")) {
          i += 4;
          continue;
        }
        if (cur.startsWith("ITEM: SURFS")) {
          columns = cur
            .replace(/^ITEM:\s*SURFS\s*/i, "")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          i += 1;
          while (i < rawLines.length) {
            const rowStr = rawLines[i].trim();
            if (!rowStr) {
              i += 1;
              continue;
            }
            if (rowStr.startsWith("ITEM:")) break;
            const parts = rowStr.split(/\s+/);
            if (parts.length >= columns.length && columns.length > 0) {
              const nums = parts.slice(0, columns.length).map(Number);
              if (nums.every(Number.isFinite)) rows.push(nums);
            }
            i += 1;
          }
          continue;
        }
        i += 1;
      }

      if (columns.length > 0 && rows.length > 0) {
        timesteps.push({
          timestep,
          numSurfs: numSurfs || rows.length,
          columns,
          rows,
        });
      }
      continue;
    }
    i += 1;
  }

  // Fallback: generic delimited table with header row
  if (!foundSpartaHeader) {
    let columns: string[] = [];
    const rows: number[][] = [];
    for (const raw of rawLines) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || line.startsWith("%")) continue;
      const parts = line.includes(",")
        ? line.split(",").map((s) => s.trim())
        : line.split(/\s+/);
      if (columns.length === 0) {
        const allNum = parts.every((p) => p !== "" && Number.isFinite(Number(p)));
        if (allNum) {
          columns = parts.map((_, idx) => `col_${idx + 1}`);
          rows.push(parts.map(Number));
        } else {
          columns = parts;
        }
      } else if (parts.length >= columns.length) {
        const nums = parts.slice(0, columns.length).map(Number);
        if (nums.every(Number.isFinite)) rows.push(nums);
      }
    }
    if (columns.length > 0 && rows.length > 0) {
      timesteps.push({
        timestep: 0,
        numSurfs: rows.length,
        columns,
        rows,
      });
    }
  }

  const firstCols = timesteps[0]?.columns ?? [];
  return {
    filename,
    dim: detectDimFromColumns(firstCols),
    timesteps,
  };
}

/**
 * Automatically maps SPARTA `dump surf` columns to physical quantities.
 * Recognizes both explicit names (`fx`, `fy`, `press`, `etot`) and Agora's
 * standard `f_fsurf[1..N]` ordering from `compute csurf surf all air n press fx fy (fz) etot`.
 */
export function detectSurfColumnMapping(
  columns: string[],
  dim: Dimension
): SurfColumnMapping {
  const lower = columns.map((c) => c.toLowerCase());
  const findExact = (names: string[]): number | null => {
    for (const name of names) {
      const idx = lower.indexOf(name);
      if (idx !== -1) return idx;
    }
    return null;
  };

  const idCol = findExact(["id", "surf_id", "elem_id"]);
  let fxCol = findExact(["fx", "f_x", "force_x"]);
  let fyCol = findExact(["fy", "f_y", "force_y"]);
  let fzCol = dim === 3 ? findExact(["fz", "f_z", "force_z"]) : null;
  let pressCol = findExact(["press", "p", "pressure"]);
  let heatCol = findExact(["etot", "ke", "q", "qw", "heat", "heat_flux"]);
  let countCol = findExact(["n", "hits", "count", "ncoll"]);

  // Detect SPARTA `f_*[k]` or `c_*[k]` indexed columns (Agora default convention)
  const indexedCols: number[] = [];
  lower.forEach((col, idx) => {
    if (/^[fc]_[^[]+\[\d+\]$/.test(col)) indexedCols.push(idx);
  });

  if (fxCol === null && fyCol === null && indexedCols.length >= 3) {
    if (dim === 2 && indexedCols.length === 5) {
      // Agora 2D default: n, press, fx, fy, etot
      countCol = indexedCols[0];
      pressCol = indexedCols[1];
      fxCol = indexedCols[2];
      fyCol = indexedCols[3];
      heatCol = indexedCols[4];
    } else if (dim === 3 && indexedCols.length === 6) {
      // Agora 3D default: n, press, fx, fy, fz, etot
      countCol = indexedCols[0];
      pressCol = indexedCols[1];
      fxCol = indexedCols[2];
      fyCol = indexedCols[3];
      fzCol = indexedCols[4];
      heatCol = indexedCols[5];
    } else if (dim === 2 && indexedCols.length === 3) {
      // Common 2D compact: fx, fy, ke/etot
      fxCol = indexedCols[0];
      fyCol = indexedCols[1];
      heatCol = indexedCols[2];
    } else if (dim === 3 && indexedCols.length === 4) {
      // Common 3D compact: fx, fy, fz, ke/etot
      fxCol = indexedCols[0];
      fyCol = indexedCols[1];
      fzCol = indexedCols[2];
      heatCol = indexedCols[3];
    } else {
      // Fallback: pick first 2-3 indexed columns as fx, fy, (fz)
      fxCol = indexedCols[0] ?? null;
      fyCol = indexedCols[1] ?? null;
      fzCol = dim === 3 ? (indexedCols[2] ?? null) : null;
    }
  }

  return { idCol, fxCol, fyCol, fzCol, pressCol, heatCol, countCol };
}

function getColumnIndex(lowerCols: string[], name: string): number {
  return lowerCols.indexOf(name);
}

/**
 * Computes geometry bounds, element areas, integrated aerodynamic forces & coefficients
 * (CD, CL, Cm, L/D), peak pressure/Cp, and peak/total heat flux.
 */
export function computeAeroSummary(
  snapshot: SurfDumpTimestep,
  mapping: SurfColumnMapping,
  inputs: AeroInputs
): AeroSummary {
  const lower = snapshot.columns.map((c) => c.toLowerCase());
  const iV1x = getColumnIndex(lower, "v1x");
  const iV1y = getColumnIndex(lower, "v1y");
  const iV1z = getColumnIndex(lower, "v1z");
  const iV2x = getColumnIndex(lower, "v2x");
  const iV2y = getColumnIndex(lower, "v2y");
  const iV2z = getColumnIndex(lower, "v2z");
  const iV3x = getColumnIndex(lower, "v3x");
  const iV3y = getColumnIndex(lower, "v3y");
  const iV3z = getColumnIndex(lower, "v3z");
  const iCx = getColumnIndex(lower, "cx");
  const iCy = getColumnIndex(lower, "cy");
  const iCz = getColumnIndex(lower, "cz");
  const iArea = getColumnIndex(lower, "area");

  const rho = Math.max(inputs.rhoKgM3, 1e-30);
  const vel = Math.max(inputs.velocityMs, 1e-9);
  const qInf = 0.5 * rho * vel * vel;
  const stantonDenom = 0.5 * rho * vel * vel * vel;

  let xmin = Infinity;
  let xmax = -Infinity;
  let ymin = Infinity;
  let ymax = -Infinity;
  let zmin = Infinity;
  let zmax = -Infinity;

  const includeBound = (x: number, y: number, z: number) => {
    if (x < xmin) xmin = x;
    if (x > xmax) xmax = x;
    if (y < ymin) ymin = y;
    if (y > ymax) ymax = y;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
  };

  // First pass: centroids, areas, bounds
  const rawElems = snapshot.rows.map((row, idx) => {
    const id = mapping.idCol !== null ? Math.round(row[mapping.idCol]) : idx + 1;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let area = 0;
    let areaX = 0;

    if (inputs.dim === 3 && iV1x >= 0 && iV2x >= 0 && iV3x >= 0 && iV1y >= 0 && iV2y >= 0 && iV3y >= 0 && iV1z >= 0 && iV2z >= 0 && iV3z >= 0) {
      const x1 = row[iV1x], y1 = row[iV1y], z1 = row[iV1z];
      const x2 = row[iV2x], y2 = row[iV2y], z2 = row[iV2z];
      const x3 = row[iV3x], y3 = row[iV3y], z3 = row[iV3z];
      includeBound(x1, y1, z1);
      includeBound(x2, y2, z2);
      includeBound(x3, y3, z3);
      cx = (x1 + x2 + x3) / 3;
      cy = (y1 + y2 + y3) / 3;
      cz = (z1 + z2 + z3) / 3;
      const e1x = x2 - x1, e1y = y2 - y1, e1z = z2 - z1;
      const e2x = x3 - x1, e2y = y3 - y1, e2z = z3 - z1;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      area = 0.5 * Math.hypot(nx, ny, nz);
      areaX = 0.5 * Math.abs(nx);
    } else if (iV1x >= 0 && iV1y >= 0 && iV2x >= 0 && iV2y >= 0) {
      const x1 = row[iV1x], y1 = row[iV1y];
      const x2 = row[iV2x], y2 = row[iV2y];
      includeBound(x1, y1, 0);
      includeBound(x2, y2, 0);
      cx = 0.5 * (x1 + x2);
      cy = 0.5 * (y1 + y2);
      cz = 0;
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      area = inputs.isAxisym ? 2 * Math.PI * Math.abs(cy) * segLen : segLen;
    } else {
      cx = iCx >= 0 ? row[iCx] : idx;
      cy = iCy >= 0 ? row[iCy] : 0;
      cz = iCz >= 0 ? row[iCz] : 0;
      includeBound(cx, cy, cz);
      area = iArea >= 0 ? Math.max(row[iArea], 0) : 1.0;
    }

    if (iArea >= 0 && row[iArea] > 0) area = row[iArea];

    return { row, id, cx, cy, cz, area, areaX };
  });

  if (!Number.isFinite(xmin)) {
    xmin = 0; xmax = 1; ymin = 0; ymax = 1; zmin = 0; zmax = 0;
  }

  const midX = 0.5 * (xmin + xmax);
  const midY = inputs.isAxisym ? 0 : 0.5 * (ymin + ymax);

  let fxSum = 0;
  let fySum = 0;
  let fzSum = 0;
  let mxSum = 0;
  let mySum = 0;
  let mzSum = 0;
  let totalWettedArea = 0;
  let areaCxSum = 0;
  let areaCySum = 0;
  let areaCzSum = 0;
  let peakPressPa: number | null = null;
  let peakHeatWm2: number | null = null;
  let totalHeatW: number | null = null;
  let totalHits: number | null = null;

  const [ox, oy, oz] = inputs.momentOrigin;

  const elements: SurfElementMetrics[] = rawElems.map(({ row, id, cx, cy, cz, area }) => {
    const rawFx = mapping.fxCol !== null ? row[mapping.fxCol] : 0;
    const rawFy = mapping.fyCol !== null ? row[mapping.fyCol] : 0;
    const rawFz = mapping.fzCol !== null ? row[mapping.fzCol] : 0;

    const mult = inputs.forceIsPerArea ? area : 1.0;
    const fx = rawFx * mult;
    const fy = rawFy * mult;
    const fz = rawFz * mult;

    // 3D moment vector r x F about momentOrigin (ox, oy, oz)
    // Frame: +X streamwise, +Y up, +Z spanwise -> Roll=Mx, Yaw=My, Pitch=Mz
    const rx = cx - ox;
    const ry = cy - oy;
    const rz = cz - oz;
    const mx = ry * fz - rz * fy;
    const my = rz * fx - rx * fz;
    const mz = rx * fy - ry * fx;

    fxSum += fx;
    fySum += fy;
    fzSum += fz;
    mxSum += mx;
    mySum += my;
    mzSum += mz;
    totalWettedArea += area;
    areaCxSum += cx * area;
    areaCySum += cy * area;
    areaCzSum += cz * area;

    const press = mapping.pressCol !== null ? row[mapping.pressCol] : null;
    const cp = press !== null ? press / qInf : null;
    if (press !== null && (peakPressPa === null || press > peakPressPa)) {
      peakPressPa = press;
    }

    const heatFlux = mapping.heatCol !== null ? row[mapping.heatCol] : null;
    const stanton = heatFlux !== null ? heatFlux / Math.max(stantonDenom, 1e-30) : null;
    if (heatFlux !== null) {
      if (peakHeatWm2 === null || heatFlux > peakHeatWm2) peakHeatWm2 = heatFlux;
      totalHeatW = (totalHeatW ?? 0) + heatFlux * area;
    }

    const hits = mapping.countCol !== null ? row[mapping.countCol] : null;
    if (hits !== null) {
      totalHits = (totalHits ?? 0) + hits;
    }

    // Angle from stagnation (-X = 0 deg, +Y = 90 deg, +X = 180 deg)
    const thetaDeg = (Math.atan2(cy - midY, -(cx - midX)) * 180) / Math.PI;

    return {
      id,
      cx,
      cy,
      cz,
      thetaDeg,
      area,
      fx,
      fy,
      fz,
      mx,
      my,
      mz,
      press,
      cp,
      heatFlux,
      stanton,
      hits,
    };
  });

  const sym = inputs.symmetryFactor;
  const fxTotal = fxSum * sym;
  // For half-body symmetry across y=0, symmetric lift cancels unless AoA != 0
  // Axisymmetric: radial force integrates to zero around the full revolution.
  const noLift = inputs.isAxisym || (sym === 2 && Math.abs(inputs.aoaDeg) < 1e-6);
  const zUp = inputs.dim === 3 && inputs.aoaPlane === "xz";
  // z-up half model is mirrored across y = 0: side force cancels, lift doubles
  const fyTotal = zUp ? (sym === 2 ? 0 : fySum) : noLift ? 0 : fySum * sym;
  const fzTotal = fzSum * sym;
  const upTotal = zUp ? fzTotal : fyTotal;

  const rad = (inputs.aoaDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const dragN = fxTotal * cosA + upTotal * sinA;
  const liftN = -fxTotal * sinA + upTotal * cosA;
  const sideN = zUp ? fyTotal : fzTotal;

  // Same sense in both planes: positive pitch = up-force acting aft of the origin.
  const rollMomentNm = zUp && sym === 2 ? 0 : mxSum * sym;
  const yawMomentNm = zUp ? (sym === 2 ? 0 : mzSum) : mySum * sym;
  const pitchMomentNm = zUp ? -mySum * sym : noLift ? 0 : mzSum * sym;

  const dx = Math.max(xmax - xmin, 1e-9);
  const dy = Math.max(ymax - ymin, 1e-9);
  const dz = Math.max(zmax - zmin, 1e-9);
  const rMax = Math.max(Math.abs(ymax), Math.abs(ymin), 1e-9);

  const autoRefAreaAxisym = Math.PI * rMax * rMax;
  // Area projected along x: each ray crosses a convex body twice. Exact for convex bodies,
  // an overestimate where parts shadow each other. Falls back to the bounding box.
  const projectedX = 0.5 * rawElems.reduce((s, e) => s + e.areaX, 0) * sym;
  const autoRefAreaFrontal =
    inputs.dim === 3
      ? projectedX > 0
        ? Math.min(projectedX, dy * dz * sym)
        : dy * dz * sym
      : inputs.isAxisym
        ? autoRefAreaAxisym
        : dy * sym;
  const autoRefAreaChord = dx;
  const autoRefLength = dx;
  const autoRefSpan = inputs.dim === 3 ? dz : dx;

  const sRef = Math.max(inputs.refArea, 1e-12);
  const lRef = Math.max(inputs.refLength, 1e-12);
  const bRef = Math.max(inputs.refSpan || inputs.refLength, 1e-12);

  const cd = dragN / (qInf * sRef);
  const cl = liftN / (qInf * sRef);
  const cy = sideN / (qInf * sRef);
  const cmRoll = rollMomentNm / (qInf * sRef * bRef);
  const cmYaw = yawMomentNm / (qInf * sRef * bRef);
  const cmPitch = pitchMomentNm / (qInf * sRef * lRef);
  const lOverD = Math.abs(cd) > 1e-9 ? cl / cd : null;

  const safeArea = Math.max(totalWettedArea, 1e-18);
  const centroid: [number, number, number] = [
    areaCxSum / safeArea,
    areaCySum / safeArea,
    areaCzSum / safeArea,
  ];

  return {
    qInf,
    fxTotal,
    fyTotal,
    fzTotal,
    dragN,
    liftN,
    sideN,
    rollMomentNm,
    yawMomentNm,
    pitchMomentNm,
    cd,
    cl,
    cy,
    cmRoll,
    cmYaw,
    cmPitch,
    cm: cmPitch,
    lOverD,
    peakPressPa,
    peakCp: peakPressPa !== null ? peakPressPa / qInf : null,
    peakHeatWm2,
    totalHeatW: totalHeatW !== null ? totalHeatW * sym : null,
    peakStanton: peakHeatWm2 !== null ? peakHeatWm2 / Math.max(stantonDenom, 1e-30) : null,
    totalWettedArea: totalWettedArea * sym,
    totalHits: totalHits !== null ? totalHits * sym : null,
    elementCount: elements.length,
    centroid,
    bounds: { xmin, xmax, ymin, ymax, zmin, zmax },
    autoRefAreaFrontal,
    autoRefAreaAxisym,
    autoRefAreaChord,
    autoRefLength,
    autoRefSpan,
    elements,
  };
}

/**
 * Generates a physically plausible synthetic SPARTA `dump surf` file
 * (Modified Newtonian + hypersonic stagnation heat flux on a 2D cylinder/hemisphere
 * or 3D sphere at slight AoA) so users can preview 6-DOF forces & moments immediately.
 */
export function generateSampleSurfDump(params: {
  dim: Dimension;
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  radiusM?: number;
}): string {
  const { dim, isAxisym, rhoKgM3, velocityMs, radiusM = 0.5 } = params;
  const qInf = 0.5 * rhoKgM3 * velocityMs * velocityMs;
  const qStag = 0.42 * 0.5 * rhoKgM3 * Math.pow(velocityMs, 3);

  if (dim === 3) {
    // 3D UV-sphere triangles with slight pitch flow offset (5 deg) so Lift & Pitch/Roll/Yaw are exercised
    const nLat = 12;
    const nLon = 24;
    const aoaRad = (5 * Math.PI) / 180;
    const vxDir = Math.cos(aoaRad);
    const vyDir = Math.sin(aoaRad);
    const rows: string[] = [];
    let elemId = 1;

    const pt = (phi: number, lam: number): [number, number, number] => [
      -radiusM * Math.cos(phi),
      radiusM * Math.sin(phi) * Math.cos(lam),
      radiusM * Math.sin(phi) * Math.sin(lam),
    ];

    const pushTri = (
      a: [number, number, number],
      b: [number, number, number],
      c: [number, number, number]
    ) => {
      const cx = (a[0] + b[0] + c[0]) / 3;
      const cy = (a[1] + b[1] + c[1]) / 3;
      const cz = (a[2] + b[2] + c[2]) / 3;
      const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
      const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
      const nxRaw = e1y * e2z - e1z * e2y;
      const nyRaw = e1z * e2x - e1x * e2z;
      const nzRaw = e1x * e2y - e1y * e2x;
      const area = 0.5 * Math.hypot(nxRaw, nyRaw, nzRaw);
      if (area < 1e-10) return;

      // Outward unit normal for sphere centered at origin
      const rNorm = Math.hypot(cx, cy, cz) || 1;
      const nx = cx / rNorm;
      const ny = cy / rNorm;
      const nz = cz / rNorm;

      // Cosine of angle between incoming flow (-vxDir, -vyDir, 0) and outward normal
      const cosImpact = Math.max(0, -(nx * vxDir + ny * vyDir));
      const press = qInf * (1.84 * cosImpact * cosImpact + 0.04);
      // Force on surface points inward (-n) for pressure + slight streamwise shear
      const fx = (-press * nx + qInf * 0.14 * cosImpact * vxDir) * area;
      const fy = (-press * ny + qInf * 0.14 * cosImpact * vyDir) * area;
      const fz = -press * nz * area;
      const heat = qStag * (Math.pow(cosImpact, 1.35) + 0.02);
      const hits = Math.round(40 + 300 * cosImpact);

      rows.push(
        `${elemId++} ${a[0].toFixed(5)} ${a[1].toFixed(5)} ${a[2].toFixed(5)} ` +
          `${b[0].toFixed(5)} ${b[1].toFixed(5)} ${b[2].toFixed(5)} ` +
          `${c[0].toFixed(5)} ${c[1].toFixed(5)} ${c[2].toFixed(5)} ` +
          `${hits} ${press.toExponential(5)} ${fx.toExponential(5)} ${fy.toExponential(5)} ${fz.toExponential(5)} ${heat.toExponential(5)}`
      );
    };

    for (let i = 0; i < nLat; i++) {
      const p1 = (Math.PI * i) / nLat;
      const p2 = (Math.PI * (i + 1)) / nLat;
      for (let j = 0; j < nLon; j++) {
        const l1 = (2 * Math.PI * j) / nLon;
        const l2 = (2 * Math.PI * (j + 1)) / nLon;
        const a = pt(p1, l1);
        const b = pt(p2, l1);
        const c = pt(p2, l2);
        const d = pt(p1, l2);
        if (i > 0) pushTri(a, b, d);
        if (i < nLat - 1) pushTri(b, c, d);
      }
    }

    return [
      "ITEM: TIMESTEP",
      "2000",
      "ITEM: NUMBER OF SURFS",
      String(rows.length),
      "ITEM: BOX BOUNDS oo oo oo",
      "-2.0 3.0",
      "-2.0 2.0",
      "-2.0 2.0",
      "ITEM: SURFS id v1x v1y v1z v2x v2y v2z v3x v3y v3z f_fsurf[1] f_fsurf[2] f_fsurf[3] f_fsurf[4] f_fsurf[5] f_fsurf[6]",
      ...rows,
      "",
    ].join("\n");
  }

  const nSeg = isAxisym ? 32 : 64;
  const lines: string[] = [
    "ITEM: TIMESTEP",
    "2000",
    "ITEM: NUMBER OF SURFS",
    String(nSeg),
    "ITEM: BOX BOUNDS oo oo pp",
    `-2.0 3.0`,
    isAxisym ? `0.0 2.0` : `-2.0 2.0`,
    `-0.5 0.5`,
    "ITEM: SURFS id v1x v1y v2x v2y f_fsurf[1] f_fsurf[2] f_fsurf[3] f_fsurf[4] f_fsurf[5]",
  ];

  const startAngle = isAxisym ? 0 : -Math.PI;
  const endAngle = Math.PI;
  const dTheta = (endAngle - startAngle) / nSeg;

  for (let i = 0; i < nSeg; i++) {
    const a1 = startAngle + i * dTheta;
    const a2 = startAngle + (i + 1) * dTheta;
    const x1 = -radiusM * Math.cos(a1);
    const y1 = radiusM * Math.sin(a1);
    const x2 = -radiusM * Math.cos(a2);
    const y2 = radiusM * Math.sin(a2);
    const cy = 0.5 * (y1 + y2);
    const segLen = Math.hypot(x2 - x1, y2 - y1);
    const area = isAxisym ? 2 * Math.PI * Math.abs(cy) * segLen : segLen;

    const am = 0.5 * (a1 + a2);
    const cosImpact = Math.max(0, Math.cos(am));
    const sinImpact = Math.sin(am);
    const press = qInf * (1.84 * cosImpact * cosImpact + 0.04);
    const tau = qInf * 0.18 * cosImpact * Math.abs(sinImpact);
    const fx = (press * cosImpact + tau * Math.abs(sinImpact)) * area;
    const fy = (-press * sinImpact + tau * cosImpact * Math.sign(sinImpact)) * area;
    const heat = qStag * (Math.pow(cosImpact, 1.35) + 0.02);
    const hits = Math.round(80 + 420 * cosImpact);

    lines.push(
      `${i + 1} ${x1.toFixed(6)} ${y1.toFixed(6)} ${x2.toFixed(6)} ${y2.toFixed(6)} ` +
        `${hits} ${press.toExponential(5)} ${fx.toExponential(5)} ${fy.toExponential(5)} ${heat.toExponential(5)}`
    );
  }

  return lines.join("\n") + "\n";
}

export function exportSurfMetricsCsv(summary: AeroSummary): string {
  const meta = [
    `# CD=${summary.cd.toFixed(6)} CL=${summary.cl.toFixed(6)} CY=${summary.cy.toFixed(6)}`,
    `# CM_roll(Mx)=${summary.cmRoll.toFixed(6)} CM_yaw(My)=${summary.cmYaw.toFixed(6)} CM_pitch(Mz)=${summary.cmPitch.toFixed(6)}`,
  ];
  const header =
    "id,cx,cy,cz,theta_deg,area,press_Pa,Cp,heat_flux_W_m2,Stanton,fx_N,fy_N,fz_N,mx_Nm,my_Nm,mz_Nm,hits";
  const rows = summary.elements.map((e) =>
    [
      e.id,
      e.cx.toFixed(6),
      e.cy.toFixed(6),
      e.cz.toFixed(6),
      e.thetaDeg.toFixed(2),
      e.area.toExponential(5),
      e.press !== null ? e.press.toExponential(5) : "",
      e.cp !== null ? e.cp.toFixed(5) : "",
      e.heatFlux !== null ? e.heatFlux.toExponential(5) : "",
      e.stanton !== null ? e.stanton.toExponential(5) : "",
      e.fx.toExponential(5),
      e.fy.toExponential(5),
      e.fz.toExponential(5),
      e.mx.toExponential(5),
      e.my.toExponential(5),
      e.mz.toExponential(5),
      e.hits !== null ? e.hits.toFixed(2) : "",
    ].join(",")
  );
  return [...meta, header, ...rows].join("\n") + "\n";
}
