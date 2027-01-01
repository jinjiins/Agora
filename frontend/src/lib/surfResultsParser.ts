import { Dimension } from "./surfParser";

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

export interface AeroInputs {
  dim: Dimension;
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  aoaDeg: number;
  refArea: number;
  refLength: number;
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
  pitchMomentNm: number;
  cd: number;
  cl: number;
  cm: number;
  lOverD: number | null;
  peakPressPa: number | null;
  peakCp: number | null;
  peakHeatWm2: number | null;
  totalHeatW: number | null;
  peakStanton: number | null;
  totalWettedArea: number;
  totalHits: number | null;
  elementCount: number;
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

    return { row, id, cx, cy, cz, area };
  });

  if (!Number.isFinite(xmin)) {
    xmin = 0; xmax = 1; ymin = 0; ymax = 1; zmin = 0; zmax = 0;
  }

  const midX = 0.5 * (xmin + xmax);
  const midY = inputs.isAxisym ? 0 : 0.5 * (ymin + ymax);

  let fxSum = 0;
  let fySum = 0;
  let fzSum = 0;
  let mzSum = 0;
  let totalWettedArea = 0;
  let peakPressPa: number | null = null;
  let peakHeatWm2: number | null = null;
  let totalHeatW: number | null = null;
  let totalHits: number | null = null;

  const [ox, oy] = inputs.momentOrigin;

  const elements: SurfElementMetrics[] = rawElems.map(({ row, id, cx, cy, cz, area }) => {
    const rawFx = mapping.fxCol !== null ? row[mapping.fxCol] : 0;
    const rawFy = mapping.fyCol !== null ? row[mapping.fyCol] : 0;
    const rawFz = mapping.fzCol !== null ? row[mapping.fzCol] : 0;

    const mult = inputs.forceIsPerArea ? area : 1.0;
    const fx = rawFx * mult;
    const fy = rawFy * mult;
    const fz = rawFz * mult;

    fxSum += fx;
    fySum += fy;
    fzSum += fz;
    mzSum += (cx - ox) * fy - (cy - oy) * fx;
    totalWettedArea += area;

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
  const fyTotal = fySum * (sym === 2 && Math.abs(inputs.aoaDeg) < 1e-6 ? 0 : sym);
  const fzTotal = fzSum * sym;

  const rad = (inputs.aoaDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const dragN = fxTotal * cosA + fyTotal * sinA;
  const liftN = -fxTotal * sinA + fyTotal * cosA;
  const pitchMomentNm = mzSum * sym;

  const dx = Math.max(xmax - xmin, 1e-9);
  const dy = Math.max(ymax - ymin, 1e-9);
  const dz = Math.max(zmax - zmin, 1e-9);
  const rMax = Math.max(Math.abs(ymax), Math.abs(ymin), 1e-9);

  const autoRefAreaAxisym = Math.PI * rMax * rMax;
  const autoRefAreaFrontal =
    inputs.dim === 3
      ? dy * dz
      : inputs.isAxisym
        ? autoRefAreaAxisym
        : dy * sym;
  const autoRefAreaChord = dx;
  const autoRefLength = dx;

  const sRef = Math.max(inputs.refArea, 1e-12);
  const lRef = Math.max(inputs.refLength, 1e-12);

  const cd = dragN / (qInf * sRef);
  const cl = liftN / (qInf * sRef);
  const cm = pitchMomentNm / (qInf * sRef * lRef);
  const lOverD = Math.abs(cd) > 1e-9 ? cl / cd : null;

  return {
    qInf,
    fxTotal,
    fyTotal,
    fzTotal,
    dragN,
    liftN,
    pitchMomentNm,
    cd,
    cl,
    cm,
    lOverD,
    peakPressPa,
    peakCp: peakPressPa !== null ? peakPressPa / qInf : null,
    peakHeatWm2,
    totalHeatW: totalHeatW !== null ? totalHeatW * sym : null,
    peakStanton: peakHeatWm2 !== null ? peakHeatWm2 / Math.max(stantonDenom, 1e-30) : null,
    totalWettedArea: totalWettedArea * sym,
    totalHits: totalHits !== null ? totalHits * sym : null,
    elementCount: elements.length,
    bounds: { xmin, xmax, ymin, ymax, zmin, zmax },
    autoRefAreaFrontal,
    autoRefAreaAxisym,
    autoRefAreaChord,
    autoRefLength,
    elements,
  };
}

/**
 * Generates a physically plausible synthetic SPARTA `dump surf` file
 * (Modified Newtonian + hypersonic stagnation heat flux on a cylinder/hemisphere)
 * so users can preview the Results & Aero tab immediately.
 */
export function generateSampleSurfDump(params: {
  dim: Dimension;
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  radiusM?: number;
}): string {
  const { isAxisym, rhoKgM3, velocityMs, radiusM = 0.5 } = params;
  const nSeg = isAxisym ? 32 : 64;
  const qInf = 0.5 * rhoKgM3 * velocityMs * velocityMs;
  const qStag = 0.42 * 0.5 * rhoKgM3 * Math.pow(velocityMs, 3);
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
    // Angle measured from -X stagnation point
    const x1 = -radiusM * Math.cos(a1);
    const y1 = radiusM * Math.sin(a1);
    const x2 = -radiusM * Math.cos(a2);
    const y2 = radiusM * Math.sin(a2);
    const cx = 0.5 * (x1 + x2);
    const cy = 0.5 * (y1 + y2);
    const segLen = Math.hypot(x2 - x1, y2 - y1);
    const area = isAxisym ? 2 * Math.PI * Math.abs(cy) * segLen : segLen;

    const am = 0.5 * (a1 + a2);
    const cosImpact = Math.max(0, Math.cos(am)); // >0 on windward side
    const sinImpact = Math.sin(am);
    // Slight realistic shear + modified Newtonian Cp_max ≈ 1.84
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
  const header = "id,cx,cy,cz,theta_deg,area,press_Pa,Cp,heat_flux_W_m2,Stanton,fx_N,fy_N,fz_N,hits";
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
      e.hits !== null ? e.hits.toFixed(2) : "",
    ].join(",")
  );
  return [header, ...rows].join("\n") + "\n";
}
