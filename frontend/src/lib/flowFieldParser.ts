import { Dimension } from "./surfParser";

const KB = 1.380649e-23;
const AVOGADRO = 6.02214076e23;
const GAMMA_AIR = 1.4;

export interface FlowFieldMapping {
  xcCol: number | null;
  ycCol: number | null;
  zcCol: number | null;
  xloCol: number | null;
  xhiCol: number | null;
  yloCol: number | null;
  yhiCol: number | null;
  zloCol: number | null;
  zhiCol: number | null;
  nCol: number | null;
  nrhoCol: number | null;
  uCol: number | null;
  vCol: number | null;
  wCol: number | null;
  tempCol: number | null;
  pressCol: number | null;
}

export interface FlowFieldTimestep {
  timestep: number;
  numCells: number;
  columns: string[];
  /** Column-major Float32Array storage for low memory and fast slicing/rendering */
  colData: Float32Array[];
  bounds: {
    xmin: number;
    xmax: number;
    ymin: number;
    ymax: number;
    zmin: number;
    zmax: number;
  };
}

export interface ParsedFlowField {
  filename: string;
  dim: Dimension;
  timesteps: FlowFieldTimestep[];
  mapping: FlowFieldMapping;
}

export type BuiltinFlowQuantity =
  | "press"
  | "temp"
  | "nrho"
  | "speed"
  | "mach"
  | "ppc"
  | "u"
  | "v"
  | "w";

export type FlowQuantityKey = BuiltinFlowQuantity | `raw:${string}`;

export interface FlowQuantityMeta {
  key: FlowQuantityKey;
  label: string;
  shortLabel: string;
  unit: string;
  defaultLog: boolean;
  diverging?: boolean;
  derived?: boolean;
}

export type SlicePlane = "xy" | "xz" | "yz";

export interface SliceCell {
  idx: number;
  /** Horizontal coordinate in slice view */
  h: number;
  /** Vertical coordinate in slice view */
  v: number;
  /** Cell width in slice view */
  dh: number;
  /** Cell height in slice view */
  dv: number;
  /** In-plane velocity components (for vector overlay) */
  vh: number;
  vv: number;
  /** Primary scalar value */
  val: number;
  /** Original 3D/2D coords for probe readout */
  x: number;
  y: number;
  z: number;
}

export interface ExtractedFlowSlice {
  plane: SlicePlane;
  sliceCoord: number;
  hLabel: string;
  vLabel: string;
  hMin: number;
  hMax: number;
  vMin: number;
  vMax: number;
  /** Sorted coarsest-first so fine AMR cells always draw cleanly on top */
  cells: SliceCell[];
  activeCount: number;
  minVal: number;
  maxVal: number;
  p02Val: number;
  p98Val: number;
  medianVal: number;
  minPosVal: number;
  hasVectors: boolean;
}

export function detectFlowFieldMapping(columns: string[], dimHint?: Dimension): FlowFieldMapping {
  const lower = columns.map((c) => c.toLowerCase());
  const find = (names: string[]): number | null => {
    for (const name of names) {
      const idx = lower.indexOf(name);
      if (idx !== -1) return idx;
    }
    return null;
  };

  const xcCol = find(["xc", "x"]);
  const ycCol = find(["yc", "y"]);
  const zcCol = find(["zc", "z"]);
  const xloCol = find(["xlo"]);
  const xhiCol = find(["xhi"]);
  const yloCol = find(["ylo"]);
  const yhiCol = find(["yhi"]);
  const zloCol = find(["zlo"]);
  const zhiCol = find(["zhi"]);

  const fgridCount = lower.filter((c) => c.startsWith("f_fgrid[")).length;
  const is3d =
    dimHint === 3 ||
    zcCol !== null ||
    zloCol !== null ||
    zhiCol !== null ||
    fgridCount >= 7;

  // Agora default compute/fix ordering:
  // 2D: compute cgrid (n nrho u v) + ctherm (temp press) -> f_fgrid[1..6]
  // 3D: compute cgrid (n nrho u v w) + ctherm (temp press) -> f_fgrid[1..7]
  const nCol = find(["n", "ppc", "f_fgrid[1]", "c_cgrid[1]"]);
  const nrhoCol = find(["nrho", "numrho", "f_fgrid[2]", "c_cgrid[2]"]);
  const uCol = find(["u", "vx", "f_fgrid[3]", "c_cgrid[3]"]);
  const vCol = find(["v", "vy", "f_fgrid[4]", "c_cgrid[4]"]);
  const wCol = is3d ? find(["w", "vz", "f_fgrid[5]", "c_cgrid[5]"]) : find(["w", "vz"]);
  const tempCol = find([
    "temp",
    "t",
    is3d ? "f_fgrid[6]" : "f_fgrid[5]",
    "c_ctherm[1]",
  ]);
  const pressCol = find([
    "press",
    "p",
    "pressure",
    is3d ? "f_fgrid[7]" : "f_fgrid[6]",
    "c_ctherm[2]",
  ]);

  return {
    xcCol,
    ycCol,
    zcCol,
    xloCol,
    xhiCol,
    yloCol,
    yhiCol,
    zloCol,
    zhiCol,
    nCol,
    nrhoCol,
    uCol,
    vCol,
    wCol,
    tempCol,
    pressCol,
  };
}

/**
 * Parse a SPARTA `dump grid` (`flow.*.dat`) file (single or multi-timestep)
 * into column-major Float32Arrays for fast interactive flowfield rendering.
 */
export function parseSpartaFlowDump(content: string, filename: string): ParsedFlowField {
  const lines = content.split(/\r?\n/);
  const timesteps: FlowFieldTimestep[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line.startsWith("ITEM: TIMESTEP")) {
      i += 1;
      continue;
    }

    const timestep = Number.parseInt((lines[i + 1] ?? "0").trim(), 10) || 0;
    i += 2;

    let expectedCells = 0;
    let boxBounds: [number, number][] = [];
    let columns: string[] = [];
    let dataStart = -1;
    let dataEnd = -1;

    while (i < lines.length) {
      const cur = lines[i].trim();
      if (cur.startsWith("ITEM: TIMESTEP")) break;

      if (cur.startsWith("ITEM: NUMBER OF CELLS")) {
        expectedCells = Number.parseInt((lines[i + 1] ?? "0").trim(), 10) || 0;
        i += 2;
        continue;
      }
      if (cur.startsWith("ITEM: BOX BOUNDS")) {
        const b: [number, number][] = [];
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const p = lines[i + k].trim().split(/\s+/);
          if (p.length >= 2) {
            const lo = Number(p[0]);
            const hi = Number(p[1]);
            if (Number.isFinite(lo) && Number.isFinite(hi)) b.push([lo, hi]);
          }
        }
        boxBounds = b;
        i += 4;
        continue;
      }
      if (cur.startsWith("ITEM: CELLS")) {
        columns = cur
          .replace(/^ITEM:\s*CELLS\s*/i, "")
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        i += 1;
        dataStart = i;
        while (i < lines.length) {
          const rowLine = lines[i].trim();
          if (rowLine.startsWith("ITEM:")) break;
          i += 1;
        }
        dataEnd = i;
        continue;
      }
      i += 1;
    }

    if (columns.length === 0 || dataStart < 0 || dataEnd <= dataStart) continue;

    const numCols = columns.length;
    const capacity = Math.max(expectedCells, dataEnd - dataStart, 16);
    const colArrays = Array.from({ length: numCols }, () => new Float32Array(capacity));
    let count = 0;

    for (let r = dataStart; r < dataEnd; r++) {
      const s = lines[r].trim();
      if (!s) continue;
      const parts = s.split(/\s+/);
      if (parts.length < numCols) continue;

      let valid = true;
      for (let c = 0; c < numCols; c++) {
        const v = Number(parts[c]);
        if (!Number.isFinite(v)) {
          // SPARTA idstr (e.g. "123-4") in column 0: hash/ignore cleanly instead of dropping the cell
          if (c === 0 && columns[0].toLowerCase().startsWith("id")) {
            colArrays[c][count] = count + 1;
          } else {
            valid = false;
            break;
          }
        } else {
          colArrays[c][count] = v;
        }
      }
      if (valid) count += 1;
    }

    if (count === 0) continue;

    const trimmedCols = colArrays.map((arr) =>
      count === arr.length ? arr : arr.subarray(0, count)
    );
    const map = detectFlowFieldMapping(columns);

    let xmin = boxBounds[0]?.[0] ?? Infinity;
    let xmax = boxBounds[0]?.[1] ?? -Infinity;
    let ymin = boxBounds[1]?.[0] ?? Infinity;
    let ymax = boxBounds[1]?.[1] ?? -Infinity;
    let zmin = boxBounds[2]?.[0] ?? -0.5;
    let zmax = boxBounds[2]?.[1] ?? 0.5;

    if (!Number.isFinite(xmin) || !Number.isFinite(xmax)) {
      xmin = Infinity;
      xmax = -Infinity;
      const xArr = map.xcCol !== null ? trimmedCols[map.xcCol] : map.xloCol !== null ? trimmedCols[map.xloCol] : null;
      if (xArr) {
        for (let k = 0; k < count; k++) {
          if (xArr[k] < xmin) xmin = xArr[k];
          if (xArr[k] > xmax) xmax = xArr[k];
        }
      } else {
        xmin = 0;
        xmax = 1;
      }
    }
    if (!Number.isFinite(ymin) || !Number.isFinite(ymax)) {
      ymin = Infinity;
      ymax = -Infinity;
      const yArr = map.ycCol !== null ? trimmedCols[map.ycCol] : map.yloCol !== null ? trimmedCols[map.yloCol] : null;
      if (yArr) {
        for (let k = 0; k < count; k++) {
          if (yArr[k] < ymin) ymin = yArr[k];
          if (yArr[k] > ymax) ymax = yArr[k];
        }
      } else {
        ymin = 0;
        ymax = 1;
      }
    }

    timesteps.push({
      timestep,
      numCells: count,
      columns,
      colData: trimmedCols,
      bounds: { xmin, xmax, ymin, ymax, zmin, zmax },
    });
  }

  const firstCols = timesteps[0]?.columns ?? [];
  const mapping = detectFlowFieldMapping(firstCols);
  const dim: Dimension =
    mapping.zcCol !== null || mapping.zloCol !== null || mapping.zhiCol !== null ? 3 : 2;

  return { filename, dim, timesteps, mapping };
}

export function getAvailableQuantities(
  mapping: FlowFieldMapping,
  columns: string[],
  dim: Dimension
): FlowQuantityMeta[] {
  const list: FlowQuantityMeta[] = [];

  if (mapping.pressCol !== null || (mapping.nrhoCol !== null && mapping.tempCol !== null)) {
    list.push({
      key: "press",
      label: mapping.pressCol !== null ? "Pressure (P)" : "Pressure (n·kB·T)",
      shortLabel: "Pressure",
      unit: "Pa",
      defaultLog: true,
      derived: mapping.pressCol === null,
    });
  }
  if (mapping.tempCol !== null) {
    list.push({
      key: "temp",
      label: "Translational Temp (T_tr)",
      shortLabel: "T_trans",
      unit: "K",
      defaultLog: false,
    });
  }
  if (mapping.nrhoCol !== null) {
    list.push({
      key: "nrho",
      label: "Number Density (n)",
      shortLabel: "Density",
      unit: "m⁻³",
      defaultLog: true,
    });
  }
  if (mapping.uCol !== null && mapping.vCol !== null) {
    list.push({
      key: "speed",
      label: "Velocity Magnitude |V|",
      shortLabel: "|V|",
      unit: "m/s",
      defaultLog: false,
      derived: true,
    });
    if (mapping.tempCol !== null) {
      list.push({
        key: "mach",
        label: "Mach Number (M)",
        shortLabel: "Mach",
        unit: "",
        defaultLog: false,
        derived: true,
      });
    }
  }
  if (mapping.nCol !== null) {
    list.push({
      key: "ppc",
      label: "Particles / Cell (PPC)",
      shortLabel: "PPC",
      unit: "",
      defaultLog: false,
    });
  }
  if (mapping.uCol !== null) {
    list.push({
      key: "u",
      label: "Axial Velocity (u)",
      shortLabel: "u (Vx)",
      unit: "m/s",
      defaultLog: false,
    });
  }
  if (mapping.vCol !== null) {
    list.push({
      key: "v",
      label: "Transverse Velocity (v)",
      shortLabel: "v (Vy)",
      unit: "m/s",
      defaultLog: false,
      diverging: true,
    });
  }
  if (dim === 3 && mapping.wCol !== null) {
    list.push({
      key: "w",
      label: "Z Velocity (w)",
      shortLabel: "w (Vz)",
      unit: "m/s",
      defaultLog: false,
      diverging: true,
    });
  }

  // Add raw columns that aren't pure coordinates/id
  const skip = new Set(["id", "idstr", "xc", "yc", "zc", "xlo", "xhi", "ylo", "yhi", "zlo", "zhi"]);
  for (const col of columns) {
    if (skip.has(col.toLowerCase())) continue;
    list.push({
      key: `raw:${col}`,
      label: `Raw: ${col}`,
      shortLabel: col,
      unit: "",
      defaultLog: false,
    });
  }

  return list;
}

export function evaluateCellQuantity(
  snap: FlowFieldTimestep,
  map: FlowFieldMapping,
  idx: number,
  quantity: FlowQuantityKey,
  meanMolarMassGmol = 28.96
): number {
  const { colData, columns } = snap;
  if (quantity.startsWith("raw:")) {
    const colName = quantity.slice(4);
    const cIdx = columns.indexOf(colName);
    return cIdx >= 0 ? colData[cIdx][idx] : 0;
  }

  switch (quantity) {
    case "press": {
      if (map.pressCol !== null) return colData[map.pressCol][idx];
      if (map.nrhoCol !== null && map.tempCol !== null) {
        return colData[map.nrhoCol][idx] * KB * colData[map.tempCol][idx];
      }
      return 0;
    }
    case "temp":
      return map.tempCol !== null ? colData[map.tempCol][idx] : 0;
    case "nrho":
      return map.nrhoCol !== null ? colData[map.nrhoCol][idx] : 0;
    case "ppc":
      return map.nCol !== null ? colData[map.nCol][idx] : 0;
    case "u":
      return map.uCol !== null ? colData[map.uCol][idx] : 0;
    case "v":
      return map.vCol !== null ? colData[map.vCol][idx] : 0;
    case "w":
      return map.wCol !== null ? colData[map.wCol][idx] : 0;
    case "speed": {
      const u = map.uCol !== null ? colData[map.uCol][idx] : 0;
      const v = map.vCol !== null ? colData[map.vCol][idx] : 0;
      const w = map.wCol !== null ? colData[map.wCol][idx] : 0;
      return Math.hypot(u, v, w);
    }
    case "mach": {
      const u = map.uCol !== null ? colData[map.uCol][idx] : 0;
      const v = map.vCol !== null ? colData[map.vCol][idx] : 0;
      const w = map.wCol !== null ? colData[map.wCol][idx] : 0;
      const t = map.tempCol !== null ? colData[map.tempCol][idx] : 0;
      if (t <= 1e-6) return 0;
      const rSpec = (KB * AVOGADRO) / (Math.max(meanMolarMassGmol, 1) * 1e-3);
      const a = Math.sqrt(GAMMA_AIR * rSpec * t);
      return Math.hypot(u, v, w) / Math.max(a, 1e-6);
    }
    default:
      return 0;
  }
}

export interface CellProbeData {
  x: number;
  y: number;
  z: number;
  press: number | null;
  temp: number | null;
  nrho: number | null;
  speed: number | null;
  mach: number | null;
  ppc: number | null;
  u: number | null;
  v: number | null;
  w: number | null;
  selectedVal: number;
}

export function readCellProbe(
  snap: FlowFieldTimestep,
  map: FlowFieldMapping,
  idx: number,
  quantity: FlowQuantityKey,
  meanMolarMassGmol = 28.96
): CellProbeData {
  const { colData } = snap;
  const x =
    map.xcCol !== null
      ? colData[map.xcCol][idx]
      : map.xloCol !== null && map.xhiCol !== null
        ? 0.5 * (colData[map.xloCol][idx] + colData[map.xhiCol][idx])
        : 0;
  const y =
    map.ycCol !== null
      ? colData[map.ycCol][idx]
      : map.yloCol !== null && map.yhiCol !== null
        ? 0.5 * (colData[map.yloCol][idx] + colData[map.yhiCol][idx])
        : 0;
  const z =
    map.zcCol !== null
      ? colData[map.zcCol][idx]
      : map.zloCol !== null && map.zhiCol !== null
        ? 0.5 * (colData[map.zloCol][idx] + colData[map.zhiCol][idx])
        : 0;

  const hasVel = map.uCol !== null && map.vCol !== null;
  const hasPress = map.pressCol !== null || (map.nrhoCol !== null && map.tempCol !== null);

  return {
    x,
    y,
    z,
    press: hasPress ? evaluateCellQuantity(snap, map, idx, "press", meanMolarMassGmol) : null,
    temp: map.tempCol !== null ? colData[map.tempCol][idx] : null,
    nrho: map.nrhoCol !== null ? colData[map.nrhoCol][idx] : null,
    speed: hasVel ? evaluateCellQuantity(snap, map, idx, "speed", meanMolarMassGmol) : null,
    mach:
      hasVel && map.tempCol !== null
        ? evaluateCellQuantity(snap, map, idx, "mach", meanMolarMassGmol)
        : null,
    ppc: map.nCol !== null ? colData[map.nCol][idx] : null,
    u: map.uCol !== null ? colData[map.uCol][idx] : null,
    v: map.vCol !== null ? colData[map.vCol][idx] : null,
    w: map.wCol !== null ? colData[map.wCol][idx] : null,
    selectedVal: evaluateCellQuantity(snap, map, idx, quantity, meanMolarMassGmol),
  };
}

/**
 * Estimate 1D cell spacing along `primary` coordinate for cells grouped by `ortho` coordinate.
 * Handles both uniform grids and SPARTA multi-level AMR grids (refine 2x..5x) cleanly:
 * interior cells have symmetric left/right gaps matching their exact level spacing,
 * while boundary cells between Lv.1 and Lv.2 still have one side matching their exact level.
 */
function estimateAxisSpacings(
  primary: Float32Array,
  ortho: Float32Array,
  spanPrimary: number,
  spanOrtho: number
): Float32Array {
  const n = primary.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  if (n === 1) {
    out[0] = Math.max(spanPrimary, 1e-6);
    return out;
  }

  const orthoQuant = Math.max(spanOrtho * 1e-5, 1e-9);
  const epsGap = Math.max(spanPrimary * 1e-6, 1e-10);

  // Group indices by quantized ortho coordinate
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const key = Math.round(ortho[i] / orthoQuant);
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(i);
  }

  const leftGap = new Float32Array(n);
  const rightGap = new Float32Array(n);
  const interiorGaps: number[] = [];

  groups.forEach((indices) => {
    if (indices.length < 2) return;
    indices.sort((a, b) => primary[a] - primary[b]);
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      const gl = k > 0 ? primary[idx] - primary[indices[k - 1]] : 0;
      const gr = k + 1 < indices.length ? primary[indices[k + 1]] - primary[idx] : 0;
      leftGap[idx] = gl > epsGap ? gl : 0;
      rightGap[idx] = gr > epsGap ? gr : 0;
      if (leftGap[idx] > 0 && rightGap[idx] > 0) {
        const ratio = leftGap[idx] / rightGap[idx];
        if (ratio > 0.92 && ratio < 1.08) {
          interiorGaps.push(0.5 * (leftGap[idx] + rightGap[idx]));
        }
      }
    }
  });

  // Fallback if rows were too short to have 3+ cells
  if (interiorGaps.length === 0) {
    for (let i = 0; i < n; i++) {
      if (leftGap[i] > 0) interiorGaps.push(leftGap[i]);
      if (rightGap[i] > 0) interiorGaps.push(rightGap[i]);
    }
  }

  // Cluster interior gaps into discrete grid levels (sorted finest -> coarsest)
  const levels: number[] = [];
  if (interiorGaps.length > 0) {
    interiorGaps.sort((a, b) => a - b);
    let clusterSum = interiorGaps[0];
    let clusterCnt = 1;
    let clusterRef = interiorGaps[0];
    const clusters: Array<{ mean: number; count: number }> = [];
    for (let k = 1; k < interiorGaps.length; k++) {
      const g = interiorGaps[k];
      if (g <= clusterRef * 1.12) {
        clusterSum += g;
        clusterCnt += 1;
      } else {
        clusters.push({ mean: clusterSum / clusterCnt, count: clusterCnt });
        clusterSum = g;
        clusterCnt = 1;
        clusterRef = g;
      }
    }
    clusters.push({ mean: clusterSum / clusterCnt, count: clusterCnt });

    // Keep meaningful clusters (>= 0.3% of interior samples, or at least the top 5)
    const minCount = Math.max(2, Math.floor(interiorGaps.length * 0.003));
    const kept = clusters.filter((c) => c.count >= minCount);
    const chosen = kept.length > 0 ? kept : clusters.sort((a, b) => b.count - a.count).slice(0, 4);
    chosen.sort((a, b) => a.mean - b.mean);
    for (const c of chosen) levels.push(c.mean);
  }

  const fallback =
    levels.length > 0
      ? levels[levels.length - 1]
      : spanPrimary / Math.max(1, Math.round(Math.sqrt(n)));

  const matchLevel = (gap: number): number | null => {
    if (gap <= 0 || levels.length === 0) return null;
    let best: number | null = null;
    let bestRel = 0.14;
    for (const lv of levels) {
      const rel = Math.abs(gap - lv) / lv;
      if (rel < bestRel) {
        bestRel = rel;
        best = lv;
      }
    }
    return best;
  };

  for (let i = 0; i < n; i++) {
    const gl = leftGap[i];
    const gr = rightGap[i];
    const ml = matchLevel(gl);
    const mr = matchLevel(gr);

    if (ml !== null && mr !== null) {
      out[i] = Math.min(ml, mr);
    } else if (ml !== null) {
      out[i] = ml;
    } else if (mr !== null) {
      out[i] = mr;
    } else {
      const gMin = gl > 0 && gr > 0 ? Math.min(gl, gr) : gl > 0 ? gl : gr;
      if (gMin > 0 && levels.length > 0) {
        // Snap to nearest level
        let nearest = levels[0];
        let bestErr = Math.abs(gMin - nearest);
        for (const lv of levels) {
          const err = Math.abs(gMin - lv);
          if (err < bestErr) {
            bestErr = err;
            nearest = lv;
          }
        }
        out[i] = nearest;
      } else {
        out[i] = fallback;
      }
    }
  }

  return out;
}

/**
 * Extract a 2D renderable slice from a 2D or 3D SPARTA flowfield snapshot.
 */
export function extractFlowSlice(params: {
  snap: FlowFieldTimestep;
  map: FlowFieldMapping;
  dim: Dimension;
  plane: SlicePlane;
  sliceCoord: number;
  quantity: FlowQuantityKey;
  meanMolarMassGmol?: number;
  hideEmptyCells?: boolean;
}): ExtractedFlowSlice {
  const {
    snap,
    map,
    dim,
    plane,
    sliceCoord,
    quantity,
    meanMolarMassGmol = 28.96,
    hideEmptyCells = true,
  } = params;

  const { colData, numCells, bounds } = snap;
  const hasExplicitBounds =
    map.xloCol !== null &&
    map.xhiCol !== null &&
    map.yloCol !== null &&
    map.yhiCol !== null &&
    (dim === 2 || (map.zloCol !== null && map.zhiCol !== null));

  const getCoord = (
    cCol: number | null,
    loCol: number | null,
    hiCol: number | null,
    idx: number
  ): number => {
    if (cCol !== null) return colData[cCol][idx];
    if (loCol !== null && hiCol !== null) return 0.5 * (colData[loCol][idx] + colData[hiCol][idx]);
    return 0;
  };

  // Determine which cells belong to this slice
  const selectedIndices: number[] = [];
  if (dim === 2) {
    for (let i = 0; i < numCells; i++) selectedIndices.push(i);
  } else {
    // 3D slice: filter cells near sliceCoord along the normal axis
    const normAxis = plane === "xy" ? "z" : plane === "xz" ? "y" : "x";
    const normLo =
      normAxis === "z" ? bounds.zmin : normAxis === "y" ? bounds.ymin : bounds.xmin;
    const normHi =
      normAxis === "z" ? bounds.zmax : normAxis === "y" ? bounds.ymax : bounds.xmax;
    const normSpan = Math.max(normHi - normLo, 1e-6);

    const nCol = normAxis === "z" ? map.zcCol : normAxis === "y" ? map.ycCol : map.xcCol;
    const nLoCol = normAxis === "z" ? map.zloCol : normAxis === "y" ? map.yloCol : map.xloCol;
    const nHiCol = normAxis === "z" ? map.zhiCol : normAxis === "y" ? map.yhiCol : map.xhiCol;

    if (hasExplicitBounds && nLoCol !== null && nHiCol !== null) {
      const loArr = colData[nLoCol];
      const hiArr = colData[nHiCol];
      const eps = normSpan * 1e-5;
      for (let i = 0; i < numCells; i++) {
        if (sliceCoord >= loArr[i] - eps && sliceCoord <= hiArr[i] + eps) {
          selectedIndices.push(i);
        }
      }
    } else {
      // Collect distinct normal coordinates to determine local layer spacing around sliceCoord
      const quant = Math.max(normSpan * 1e-4, 1e-9);
      const uniqueNorms = new Set<number>();
      for (let i = 0; i < numCells; i++) {
        const nv = getCoord(nCol, nLoCol, nHiCol, i);
        uniqueNorms.add(Math.round(nv / quant) * quant);
      }
      const sortedNorms = Array.from(uniqueNorms).sort((a, b) => a - b);

      // Estimate coarse layer spacing from median/p75 gap between consecutive unique normal coords
      let coarseStep = normSpan / Math.max(1, Math.cbrt(numCells));
      if (sortedNorms.length >= 2) {
        const gaps: number[] = [];
        for (let k = 1; k < sortedNorms.length; k++) {
          const g = sortedNorms[k] - sortedNorms[k - 1];
          if (g > quant * 0.5) gaps.push(g);
        }
        if (gaps.length > 0) {
          gaps.sort((a, b) => a - b);
          coarseStep = gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * 0.85))];
        }
      }

      // Find closest plane coordinate & pick cells within half a coarse cell (keeps AMR levels overlapping the plane)
      let nearestCoord = sliceCoord;
      let bestDist = Infinity;
      for (const nv of sortedNorms) {
        const d = Math.abs(nv - sliceCoord);
        if (d < bestDist) {
          bestDist = d;
          nearestCoord = nv;
        }
      }

      // Find the two closest distinct levels (fine + coarse) near sliceCoord
      const halfBand = Math.max(coarseStep * 0.55, quant * 2);
      const candidateByKey = new Map<string, { idx: number; dist: number }>();
      const hAxis = plane === "yz" ? "y" : "x";
      const vAxis = plane === "xy" ? "y" : "z";
      const hSpan =
        hAxis === "x"
          ? Math.max(bounds.xmax - bounds.xmin, 1e-6)
          : Math.max(bounds.ymax - bounds.ymin, 1e-6);
      const vSpan =
        vAxis === "y"
          ? Math.max(bounds.ymax - bounds.ymin, 1e-6)
          : Math.max(bounds.zmax - bounds.zmin, 1e-6);
      const hQ = Math.max(hSpan * 1e-4, 1e-9);
      const vQ = Math.max(vSpan * 1e-4, 1e-9);

      for (let i = 0; i < numCells; i++) {
        const nv = getCoord(nCol, nLoCol, nHiCol, i);
        const dist = Math.abs(nv - nearestCoord);
        if (dist <= halfBand) {
          const x = getCoord(map.xcCol, map.xloCol, map.xhiCol, i);
          const y = getCoord(map.ycCol, map.yloCol, map.yhiCol, i);
          const z = getCoord(map.zcCol, map.zloCol, map.zhiCol, i);
          const hc = hAxis === "x" ? x : y;
          const vc = vAxis === "y" ? y : z;
          const key = `${Math.round(hc / hQ)}_${Math.round(vc / vQ)}`;
          const prev = candidateByKey.get(key);
          if (!prev || dist < prev.dist) {
            candidateByKey.set(key, { idx: i, dist });
          }
        }
      }
      candidateByKey.forEach((entry) => selectedIndices.push(entry.idx));
    }
  }

  const effPlane: SlicePlane = dim === 2 ? "xy" : plane;
  const hLabel = effPlane === "yz" ? "Y (m)" : "X (m)";
  const vLabel = effPlane === "xy" ? "Y (m)" : "Z (m)";
  const hMin = effPlane === "yz" ? bounds.ymin : bounds.xmin;
  const hMax = effPlane === "yz" ? bounds.ymax : bounds.xmax;
  const vMin = effPlane === "xy" ? bounds.ymin : bounds.zmin;
  const vMax = effPlane === "xy" ? bounds.ymax : bounds.zmax;
  const hSpan = Math.max(hMax - hMin, 1e-6);
  const vSpan = Math.max(vMax - vMin, 1e-6);

  const m = selectedIndices.length;
  const hArr = new Float32Array(m);
  const vArr = new Float32Array(m);
  const dhArr = new Float32Array(m);
  const dvArr = new Float32Array(m);

  for (let k = 0; k < m; k++) {
    const idx = selectedIndices[k];
    const x = getCoord(map.xcCol, map.xloCol, map.xhiCol, idx);
    const y = getCoord(map.ycCol, map.yloCol, map.yhiCol, idx);
    const z = dim === 3 ? getCoord(map.zcCol, map.zloCol, map.zhiCol, idx) : 0;
    hArr[k] = effPlane === "yz" ? y : x;
    vArr[k] = effPlane === "xy" ? y : z;

    if (hasExplicitBounds) {
      const dx = Math.abs(colData[map.xhiCol!][idx] - colData[map.xloCol!][idx]);
      const dy = Math.abs(colData[map.yhiCol!][idx] - colData[map.yloCol!][idx]);
      const dz =
        dim === 3
          ? Math.abs(colData[map.zhiCol!][idx] - colData[map.zloCol!][idx])
          : 1;
      dhArr[k] = effPlane === "yz" ? dy : dx;
      dvArr[k] = effPlane === "xy" ? dy : dz;
    }
  }

  const finalDh = hasExplicitBounds ? dhArr : estimateAxisSpacings(hArr, vArr, hSpan, vSpan);
  const finalDv = hasExplicitBounds ? dvArr : estimateAxisSpacings(vArr, hArr, vSpan, hSpan);

  const hasVectors =
    effPlane === "xy"
      ? map.uCol !== null && map.vCol !== null
      : effPlane === "xz"
        ? map.uCol !== null && map.wCol !== null
        : map.vCol !== null && map.wCol !== null;

  const cells: SliceCell[] = [];
  const activeVals: number[] = [];
  let minPosVal = Infinity;

  for (let k = 0; k < m; k++) {
    const idx = selectedIndices[k];
    // Skip empty solid-interior cells when PPC & nrho are both 0
    if (hideEmptyCells) {
      const nVal = map.nCol !== null ? colData[map.nCol][idx] : null;
      const nrhoVal = map.nrhoCol !== null ? colData[map.nrhoCol][idx] : null;
      if (
        (nVal !== null && nVal <= 0 && (nrhoVal === null || nrhoVal <= 0)) ||
        (nVal === null && nrhoVal !== null && nrhoVal <= 0)
      ) {
        continue;
      }
    }

    const val = evaluateCellQuantity(snap, map, idx, quantity, meanMolarMassGmol);
    if (!Number.isFinite(val)) continue;

    const u = map.uCol !== null ? colData[map.uCol][idx] : 0;
    const v = map.vCol !== null ? colData[map.vCol][idx] : 0;
    const w = map.wCol !== null ? colData[map.wCol][idx] : 0;
    const vh = effPlane === "yz" ? v : u;
    const vv = effPlane === "xy" ? v : w;

    const x = getCoord(map.xcCol, map.xloCol, map.xhiCol, idx);
    const y = getCoord(map.ycCol, map.yloCol, map.yhiCol, idx);
    const z = dim === 3 ? getCoord(map.zcCol, map.zloCol, map.zhiCol, idx) : 0;

    cells.push({
      idx,
      h: hArr[k],
      v: vArr[k],
      dh: finalDh[k],
      dv: finalDv[k],
      vh,
      vv,
      val,
      x,
      y,
      z,
    });
    activeVals.push(val);
    if (val > 0 && val < minPosVal) minPosVal = val;
  }

  // Sort coarsest-first so fine AMR cells always overdraw cleanly on top of coarse cells
  cells.sort((a, b) => b.dh * b.dv - a.dh * a.dv);

  activeVals.sort((a, b) => a - b);
  const pct = (p: number) => {
    if (activeVals.length === 0) return 0;
    const pos = (p / 100) * (activeVals.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return lo === hi
      ? activeVals[lo]
      : activeVals[lo] + (activeVals[hi] - activeVals[lo]) * (pos - lo);
  };

  return {
    plane: effPlane,
    sliceCoord,
    hLabel,
    vLabel,
    hMin,
    hMax,
    vMin,
    vMax,
    cells,
    activeCount: cells.length,
    minVal: activeVals[0] ?? 0,
    maxVal: activeVals[activeVals.length - 1] ?? 1,
    p02Val: pct(2),
    p98Val: pct(98),
    medianVal: pct(50),
    minPosVal: Number.isFinite(minPosVal) ? minPosVal : 1e-12,
    hasVectors,
  };
}

/**
 * Generates a realistic synthetic 2D hypersonic Mach 25 bow-shock flow.*.dat
 * around a D=1 m cylinder (including Lv.2 near-body refinement) for quick testing.
 */
export function generateSampleFlowDump(isAxisym = false): string {
  const xmin = -1.5;
  const xmax = 2.5;
  const ymin = isAxisym ? 0.0 : -1.8;
  const ymax = 1.8;
  const nx = 64;
  const ny = isAxisym ? 30 : 58;
  const dx1 = (xmax - xmin) / nx;
  const dy1 = (ymax - ymin) / ny;

  // Near-body Lv.2 region (3x3 refinement)
  const lv2 = {
    xmin: isAxisym ? xmin : -0.95,
    xmax: 0.85,
    ymin: isAxisym ? 0.0 : -0.95,
    ymax: 0.95,
    r: 3,
  };

  const R = 0.5;
  const vInf = 7500;
  const tInf = 195;
  const nInf = 1.18e19;
  const pInf = nInf * KB * tInf;

  const evalField = (x: number, y: number) => {
    const rad = Math.hypot(x, y);
    if (rad < R * 0.995) {
      return { n: 0, nrho: 0, u: 0, v: 0, temp: 0, press: 0 };
    }
    // Detached bow shock parabola: x_shock(y) = -0.68 + 0.62 * y^2
    const xShock = -0.68 + 0.62 * y * y;
    const shockDist = x - xShock;
    // Smooth DSMC shock thickness (~0.09 m)
    const shockMask = 1 / (1 + Math.exp(-shockDist / 0.045));

    // Wake mask behind cylinder (x > 0, |y| < R * 1.1)
    const wakeAxial = x > 0 ? 1 - Math.exp(-x / 0.35) : 0;
    const wakeRad = Math.exp(-Math.pow(Math.abs(y) / (R * (0.95 + 0.18 * Math.max(x, 0))), 2.6));
    const wakeFactor = wakeAxial * wakeRad;

    // Stagnation compression near nose (x ~ -0.5, y ~ 0)
    const stagProx = Math.exp(-Math.pow((x + 0.52) / 0.28, 2) - Math.pow(y / 0.48, 2));
    const bodyProx = Math.exp(-Math.max(rad - R, 0) / 0.26);

    const nRatio =
      1.0 +
      shockMask * (3.8 * bodyProx + 5.5 * stagProx) * (1 - 0.85 * wakeFactor) -
      0.82 * wakeFactor;
    const nrho = Math.max(0.08 * nInf, nInf * nRatio);

    const temp =
      tInf +
      shockMask *
        (11500 * Math.exp(-Math.max(shockDist, 0) / 0.55) * Math.exp(-Math.pow(y / 1.1, 2)) +
          4800 * stagProx) *
        (1 - 0.65 * wakeFactor);

    const press = nrho * KB * temp;

    // Velocity deflection around cylinder + slow wake
    const theta = Math.atan2(y, x);
    const potSlow = Math.min(0.95, Math.pow(R / Math.max(rad, R), 2));
    const u =
      vInf *
      (1 - shockMask * (0.72 * stagProx + 0.45 * potSlow * Math.cos(2 * theta))) *
      (1 - 0.88 * wakeFactor);
    const v =
      shockMask *
      vInf *
      (0.32 * Math.sin(theta) * Math.exp(-Math.max(rad - R, 0) / 0.6) * (x < 0.35 ? 1 : 0.25) -
        0.08 * wakeFactor * Math.sign(y || 1));

    const ppc = Math.max(1, Math.round(12 * (nrho / nInf)));
    return { n: ppc, nrho, u, v, temp, press: Math.max(press, 0.05 * pInf) };
  };

  const rows: string[] = [];
  let id = 1;
  for (let iy = 0; iy < ny; iy++) {
    const cy1 = ymin + (iy + 0.5) * dy1;
    for (let ix = 0; ix < nx; ix++) {
      const cx1 = xmin + (ix + 0.5) * dx1;
      const inLv2 =
        cx1 >= lv2.xmin && cx1 <= lv2.xmax && cy1 >= lv2.ymin && cy1 <= lv2.ymax;
      if (inLv2) {
        const dx2 = dx1 / lv2.r;
        const dy2 = dy1 / lv2.r;
        for (let sy = 0; sy < lv2.r; sy++) {
          const cy2 = ymin + iy * dy1 + (sy + 0.5) * dy2;
          for (let sx = 0; sx < lv2.r; sx++) {
            const cx2 = xmin + ix * dx1 + (sx + 0.5) * dx2;
            const f = evalField(cx2, cy2);
            rows.push(
              `${id++} ${cx2.toFixed(5)} ${cy2.toFixed(5)} ${f.n} ${f.nrho.toExponential(4)} ${f.u.toFixed(1)} ${f.v.toFixed(1)} ${f.temp.toFixed(1)} ${f.press.toExponential(4)}`
            );
          }
        }
      } else {
        const f = evalField(cx1, cy1);
        rows.push(
          `${id++} ${cx1.toFixed(5)} ${cy1.toFixed(5)} ${f.n} ${f.nrho.toExponential(4)} ${f.u.toFixed(1)} ${f.v.toFixed(1)} ${f.temp.toFixed(1)} ${f.press.toExponential(4)}`
        );
      }
    }
  }

  return [
    "ITEM: TIMESTEP",
    "2000",
    "ITEM: NUMBER OF CELLS",
    String(rows.length),
    "ITEM: BOX BOUNDS oo oo pp",
    `${xmin} ${xmax}`,
    `${ymin} ${ymax}`,
    "-0.5 0.5",
    "ITEM: CELLS id xc yc f_fgrid[1] f_fgrid[2] f_fgrid[3] f_fgrid[4] f_fgrid[5] f_fgrid[6]",
    ...rows,
  ].join("\n");
}
