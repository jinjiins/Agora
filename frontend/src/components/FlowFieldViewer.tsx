"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CellProbeData,
  FlowQuantityKey,
  ParsedFlowField,
  SlicePlane,
  extractFlowSlice,
  getAvailableQuantities,
  readCellProbe,
} from "@/lib/flowFieldParser";

export type ColormapName = "inferno" | "turbo" | "viridis" | "plasma" | "coolwarm";

const COLORMAP_STOPS: Record<ColormapName, Array<[number, number, number, number]>> = {
  inferno: [
    [0.0, 0, 0, 4],
    [0.16, 40, 11, 84],
    [0.33, 101, 21, 110],
    [0.5, 159, 42, 99],
    [0.66, 212, 72, 66],
    [0.83, 245, 125, 21],
    [0.95, 250, 194, 40],
    [1.0, 252, 255, 164],
  ],
  turbo: [
    [0.0, 48, 18, 59],
    [0.14, 65, 69, 171],
    [0.28, 38, 139, 224],
    [0.43, 26, 200, 179],
    [0.57, 118, 236, 102],
    [0.71, 219, 222, 54],
    [0.85, 251, 137, 36],
    [0.94, 216, 56, 23],
    [1.0, 122, 4, 3],
  ],
  viridis: [
    [0.0, 68, 1, 84],
    [0.25, 59, 82, 139],
    [0.5, 33, 145, 140],
    [0.75, 94, 201, 98],
    [1.0, 253, 231, 37],
  ],
  plasma: [
    [0.0, 13, 8, 135],
    [0.25, 126, 3, 168],
    [0.5, 204, 71, 120],
    [0.75, 248, 149, 64],
    [1.0, 240, 249, 33],
  ],
  coolwarm: [
    [0.0, 59, 76, 192],
    [0.25, 122, 159, 248],
    [0.5, 235, 237, 240],
    [0.75, 241, 142, 112],
    [1.0, 180, 4, 38],
  ],
};

function buildColormapLut(name: ColormapName): string[] {
  const stops = COLORMAP_STOPS[name];
  const lut: string[] = new Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s0 = stops[0];
    let s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (t >= stops[k][0] && t <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const f = s1[0] > s0[0] ? (t - s0[0]) / (s1[0] - s0[0]) : 0;
    const r = Math.round(s0[1] + (s1[1] - s0[1]) * f);
    const g = Math.round(s0[2] + (s1[2] - s0[2]) * f);
    const b = Math.round(s0[3] + (s1[3] - s0[3]) * f);
    lut[i] = `rgb(${r},${g},${b})`;
  }
  return lut;
}

const COLORMAP_LUTS: Record<ColormapName, string[]> = {
  inferno: buildColormapLut("inferno"),
  turbo: buildColormapLut("turbo"),
  viridis: buildColormapLut("viridis"),
  plasma: buildColormapLut("plasma"),
  coolwarm: buildColormapLut("coolwarm"),
};

function colormapCssGradient(name: ColormapName): string {
  const stops = COLORMAP_STOPS[name]
    .map(([t, r, g, b]) => `rgb(${r},${g},${b}) ${(t * 100).toFixed(1)}%`)
    .join(", ");
  return `linear-gradient(to top, ${stops})`;
}

function fmtVal(val: number | null, digits = 3): string {
  if (val === null || !Number.isFinite(val)) return "--";
  const abs = Math.abs(val);
  if (abs === 0) return "0";
  if (abs >= 0.01 && abs < 1e4) return val.toFixed(abs >= 100 ? 1 : digits);
  return val.toExponential(2);
}

interface Props {
  flow: ParsedFlowField;
  /** Default 3D slice plane hint (e.g., "xz" when +Z up, "xy" otherwise) */
  defaultPlane?: SlicePlane;
  /** Optional body elements (centroids) from loaded surf.*.dat to overlay silhouette */
  bodyPoints?: Array<{ x: number; y: number; z: number; size?: number }>;
  /** Mean molar mass (g/mol) for Mach calculation */
  meanMolarMassGmol?: number;
  /** True when axisymmetric geometry is active */
  isAxisymHint?: boolean;
}

export default function FlowFieldViewer({
  flow,
  defaultPlane = "xy",
  bodyPoints,
  meanMolarMassGmol = 28.96,
  isAxisymHint = false,
}: Props) {
  const [snapshotIdx, setSnapshotIdx] = useState(Math.max(0, flow.timesteps.length - 1));
  const safeSnapIdx = Math.min(snapshotIdx, Math.max(0, flow.timesteps.length - 1));
  const snap = flow.timesteps[safeSnapIdx];

  const quantities = useMemo(
    () => getAvailableQuantities(flow.mapping, snap.columns, flow.dim),
    [flow.mapping, snap.columns, flow.dim]
  );

  const [quantity, setQuantity] = useState<FlowQuantityKey>(() => {
    const pref: FlowQuantityKey[] = ["press", "temp", "nrho", "speed", "ppc"];
    for (const p of pref) {
      if (quantities.some((q) => q.key === p)) return p;
    }
    return quantities[0]?.key ?? "press";
  });

  // Ensure selected quantity stays valid if a new flow file with different columns is loaded
  const activeMeta = useMemo(
    () => quantities.find((q) => q.key === quantity) ?? quantities[0],
    [quantities, quantity]
  );
  const activeQuantity: FlowQuantityKey = activeMeta?.key ?? "press";

  const [colormap, setColormap] = useState<ColormapName>("inferno");
  const [logScale, setLogScale] = useState<boolean>(true);
  const [rangeMode, setRangeMode] = useState<"robust" | "full" | "custom">("robust");
  const [customMin, setCustomMin] = useState<string>("");
  const [customMax, setCustomMax] = useState<string>("");

  const [showVectors, setShowVectors] = useState<boolean>(false);
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [hideEmpty, setHideEmpty] = useState<boolean>(true);
  const [mirrorAxisym, setMirrorAxisym] = useState<boolean>(false);

  // 3D Slice controls
  const [plane, setPlane] = useState<SlicePlane>(flow.dim === 3 ? defaultPlane : "xy");
  const [sliceCoord, setSliceCoord] = useState<number>(0);

  // Reset snapshot & defaults when a new file is loaded
  useEffect(() => {
    setSnapshotIdx(Math.max(0, flow.timesteps.length - 1));
    const b = flow.timesteps[flow.timesteps.length - 1]?.bounds;
    if (flow.dim === 3 && b) {
      const p: SlicePlane = defaultPlane;
      setPlane(p);
      const mid =
        p === "xy"
          ? b.zmin <= 0 && b.zmax >= 0
            ? 0
            : 0.5 * (b.zmin + b.zmax)
          : p === "xz"
            ? b.ymin <= 0 && b.ymax >= 0
              ? 0
              : 0.5 * (b.ymin + b.ymax)
            : b.xmin <= 0 && b.xmax >= 0
              ? 0
              : 0.5 * (b.xmin + b.xmax);
      setSliceCoord(Number(mid.toPrecision(4)));
    } else {
      setPlane("xy");
      setSliceCoord(0);
    }
    const looksAxisym =
      flow.dim === 2 &&
      b !== undefined &&
      b.ymin >= -1e-4 &&
      b.ymax > 0 &&
      (isAxisymHint || b.ymin === 0);
    setMirrorAxisym(looksAxisym);
  }, [flow, defaultPlane, isAxisymHint]);

  const handleSelectQuantity = (key: FlowQuantityKey) => {
    setQuantity(key);
    const meta = quantities.find((q) => q.key === key);
    if (meta) {
      setLogScale(meta.defaultLog);
      if (meta.diverging) setColormap("coolwarm");
      else if (colormap === "coolwarm") setColormap("inferno");
    }
    setRangeMode("robust");
  };

  const handleSelectPlane = (nextPlane: SlicePlane) => {
    setPlane(nextPlane);
    const b = snap.bounds;
    const mid =
      nextPlane === "xy"
        ? b.zmin <= 0 && b.zmax >= 0
          ? 0
          : 0.5 * (b.zmin + b.zmax)
        : nextPlane === "xz"
          ? b.ymin <= 0 && b.ymax >= 0
            ? 0
            : 0.5 * (b.ymin + b.ymax)
          : b.xmin <= 0 && b.xmax >= 0
            ? 0
            : 0.5 * (b.xmin + b.xmax);
    setSliceCoord(Number(mid.toPrecision(4)));
  };

  const normAxisRange = useMemo(() => {
    const b = snap.bounds;
    if (plane === "xy") return { label: "Z", min: b.zmin, max: b.zmax };
    if (plane === "xz") return { label: "Y", min: b.ymin, max: b.ymax };
    return { label: "X", min: b.xmin, max: b.xmax };
  }, [snap.bounds, plane]);

  const slice = useMemo(
    () =>
      extractFlowSlice({
        snap,
        map: flow.mapping,
        dim: flow.dim,
        plane: flow.dim === 3 ? plane : "xy",
        sliceCoord,
        quantity: activeQuantity,
        meanMolarMassGmol,
        hideEmptyCells: hideEmpty,
      }),
    [snap, flow.mapping, flow.dim, plane, sliceCoord, activeQuantity, meanMolarMassGmol, hideEmpty]
  );

  const canMirrorAxisym =
    flow.dim === 2 && slice.vMin >= -1e-4 && slice.vMax > 0;
  const effMirror = canMirrorAxisym && mirrorAxisym;

  // Compute active color scale domain [vLo, vHi]
  const colorDomain = useMemo(() => {
    let lo = rangeMode === "full" ? slice.minVal : slice.p02Val;
    let hi = rangeMode === "full" ? slice.maxVal : slice.p98Val;
    if (rangeMode === "custom") {
      const pLo = Number(customMin);
      const pHi = Number(customMax);
      if (customMin.trim() !== "" && Number.isFinite(pLo)) lo = pLo;
      if (customMax.trim() !== "" && Number.isFinite(pHi)) hi = pHi;
    }
    if (activeMeta?.diverging && rangeMode !== "custom") {
      const m = Math.max(Math.abs(lo), Math.abs(hi), 1e-12);
      lo = -m;
      hi = m;
    }
    if (logScale) {
      const floor = Math.max(slice.minPosVal * 0.5, 1e-30);
      lo = Math.max(lo, floor);
      hi = Math.max(hi, lo * 1.05);
    } else if (hi <= lo) {
      hi = lo + Math.max(Math.abs(lo) * 0.01, 1e-12);
    }
    return { lo, hi };
  }, [slice, rangeMode, customMin, customMax, logScale, activeMeta]);

  // Interactive pan/zoom viewport state:
  // `view` updates immediately on wheel/drag (60 FPS cached transform preview),
  // `renderView` commits after a short debounce so 450k-cell full redraws never stutter.
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const baseViewRef = useRef<{ scale: number; panX: number; panY: number }>({
    scale: 1,
    panX: 0,
    panY: 0,
  });
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 500 });
  const [view, setView] = useState({ scale: 1, panX: 0, panY: 0 });
  const [renderView, setRenderView] = useState({ scale: 1, panX: 0, panY: 0 });
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const [probe, setProbe] = useState<CellProbeData | null>(null);
  const [hoveredCellIdx, setHoveredCellIdx] = useState<number | null>(null);

  // Fit view whenever slice bounds or mirror state changes
  const resetView = useCallback(() => {
    const init = { scale: 1, panX: 0, panY: 0 };
    setView(init);
    setRenderView(init);
  }, []);

  useEffect(() => {
    if (
      view.scale === renderView.scale &&
      view.panX === renderView.panX &&
      view.panY === renderView.panY
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      setRenderView(view);
    }, 110);
    return () => window.clearTimeout(timer);
  }, [view, renderView]);

  useEffect(() => {
    resetView();
  }, [flow, plane, effMirror, resetView]);

  // Track canvas container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 100 && rect.height > 100) {
        setCanvasSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // World-to-screen mapping helper
  const worldBounds = useMemo(() => {
    const hMin = slice.hMin;
    const hMax = slice.hMax;
    const vMin = effMirror ? -slice.vMax : slice.vMin;
    const vMax = slice.vMax;
    return {
      hMin,
      hMax,
      vMin,
      vMax,
      hSpan: Math.max(hMax - hMin, 1e-6),
      vSpan: Math.max(vMax - vMin, 1e-6),
    };
  }, [slice.hMin, slice.hMax, slice.vMin, slice.vMax, effMirror]);

  const makeTransform = useCallback(
    (vState: { scale: number; panX: number; panY: number }) => {
      const padL = 52;
      const padR = 16;
      const padT = 16;
      const padB = 34;
      const plotW = Math.max(50, canvasSize.width - padL - padR);
      const plotH = Math.max(50, canvasSize.height - padT - padB);
      const basePxPerM = Math.min(plotW / worldBounds.hSpan, plotH / worldBounds.vSpan) * 0.96;
      const pxPerM = basePxPerM * vState.scale;
      const cx = padL + plotW / 2 + vState.panX;
      const cy = padT + plotH / 2 + vState.panY;
      const hMid = 0.5 * (worldBounds.hMin + worldBounds.hMax);
      const vMid = 0.5 * (worldBounds.vMin + worldBounds.vMax);
      return {
        padL,
        padR,
        padT,
        padB,
        plotW,
        plotH,
        pxPerM,
        toScreenX: (h: number) => cx + (h - hMid) * pxPerM,
        toScreenY: (v: number) => cy - (v - vMid) * pxPerM,
        toWorldH: (sx: number) => hMid + (sx - cx) / pxPerM,
        toWorldV: (sy: number) => vMid - (sy - cy) / pxPerM,
      };
    },
    [canvasSize, worldBounds]
  );

  const getTransform = useCallback(() => makeTransform(view), [makeTransform, view]);
  const getRenderTransform = useCallback(
    () => makeTransform(renderView),
    [makeTransform, renderView]
  );

  // Full-resolution flowfield render (runs on committed `renderView`, cached into `baseRef`)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(canvasSize.width * dpr));
    canvas.height = Math.max(1, Math.round(canvasSize.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const { padL, padT, plotW, plotH, pxPerM, toScreenX, toScreenY, toWorldH, toWorldV } =
      getRenderTransform();

    // Background
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);

    // Plot area background (shows solid body / empty voids cleanly)
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(padL, padT, plotW, plotH);

    // Clip to plot region
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    const lut = COLORMAP_LUTS[colormap];
    const logLo = logScale ? Math.log10(Math.max(colorDomain.lo, 1e-30)) : colorDomain.lo;
    const logHi = logScale ? Math.log10(Math.max(colorDomain.hi, 1e-30)) : colorDomain.hi;
    const invSpan = 1 / Math.max(logHi - logLo, 1e-18);

    const colorFor = (v: number) => {
      const mapped = logScale ? Math.log10(Math.max(v, colorDomain.lo)) : v;
      const t = Math.max(0, Math.min(1, (mapped - logLo) * invSpan));
      return lut[Math.round(t * 255)];
    };

    // Draw cells (already sorted coarsest-first)
    for (let i = 0; i < slice.cells.length; i++) {
      const c = slice.cells[i];
      const wPx = c.dh * pxPerM;
      const hPx = c.dv * pxPerM;
      const xPx = toScreenX(c.h - 0.5 * c.dh);
      const yPx = toScreenY(c.v + 0.5 * c.dv);

      // Viewport culling
      if (xPx + wPx < padL || xPx > padL + plotW) continue;

      const fill = colorFor(c.val);
      ctx.fillStyle = fill;

      if (yPx + hPx >= padT && yPx <= padT + plotH) {
        ctx.fillRect(xPx, yPx, wPx + 0.7, hPx + 0.7);
      }

      if (effMirror) {
        const yMirPx = toScreenY(-c.v + 0.5 * c.dv);
        if (yMirPx + hPx >= padT && yMirPx <= padT + plotH) {
          ctx.fillRect(xPx, yMirPx, wPx + 0.7, hPx + 0.7);
        }
      }
    }

    // Optional grid lines
    if (showGrid) {
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      for (let i = 0; i < slice.cells.length; i++) {
        const c = slice.cells[i];
        const wPx = c.dh * pxPerM;
        const hPx = c.dv * pxPerM;
        if (wPx < 4 || hPx < 4) continue;
        const xPx = toScreenX(c.h - 0.5 * c.dh);
        const yPx = toScreenY(c.v + 0.5 * c.dv);
        if (xPx + wPx < padL || xPx > padL + plotW) continue;
        if (yPx + hPx >= padT && yPx <= padT + plotH) {
          ctx.rect(xPx, yPx, wPx, hPx);
        }
        if (effMirror) {
          const yMirPx = toScreenY(-c.v + 0.5 * c.dv);
          if (yMirPx + hPx >= padT && yMirPx <= padT + plotH) {
            ctx.rect(xPx, yMirPx, wPx, hPx);
          }
        }
      }
      ctx.stroke();
    }

    // Optional velocity vectors (screen-space binned so density stays clean at any zoom)
    if (showVectors && slice.hasVectors) {
      const binPx = 30;
      const seen = new Set<string>();
      ctx.strokeStyle = "rgba(255,255,255,0.82)";
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.1;

      // Compute reference speed (95th percentile-ish max) for proportional length
      let maxSpd = 0;
      for (let i = 0; i < slice.cells.length; i += Math.max(1, Math.floor(slice.cells.length / 400))) {
        const s = Math.hypot(slice.cells[i].vh, slice.cells[i].vv);
        if (s > maxSpd) maxSpd = s;
      }
      maxSpd = Math.max(maxSpd, 1e-6);

      const drawArrow = (sx: number, sy: number, vh: number, vv: number) => {
        const mag = Math.hypot(vh, vv);
        if (mag < maxSpd * 0.01) return;
        const len = 7 + 12 * Math.min(1, mag / maxSpd);
        const ux = vh / mag;
        const uy = -vv / mag; // canvas Y is inverted
        const ex = sx + ux * len;
        const ey = sy + uy * len;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Arrowhead
        const head = 4.2;
        const ang = Math.atan2(ey - sy, ex - sx);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - head * Math.cos(ang - 0.45), ey - head * Math.sin(ang - 0.45));
        ctx.lineTo(ex - head * Math.cos(ang + 0.45), ey - head * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();
      };

      // Iterate finest-first (reverse) so vectors pick finest cells where refined
      for (let i = slice.cells.length - 1; i >= 0; i--) {
        const c = slice.cells[i];
        const sx = toScreenX(c.h);
        const sy = toScreenY(c.v);
        if (sx >= padL + 8 && sx <= padL + plotW - 8 && sy >= padT + 8 && sy <= padT + plotH - 8) {
          const key = `${Math.floor(sx / binPx)}_${Math.floor(sy / binPx)}`;
          if (!seen.has(key)) {
            seen.add(key);
            drawArrow(sx, sy, c.vh, c.vv);
          }
        }
        if (effMirror) {
          const syM = toScreenY(-c.v);
          if (sx >= padL + 8 && sx <= padL + plotW - 8 && syM >= padT + 8 && syM <= padT + plotH - 8) {
            const keyM = `${Math.floor(sx / binPx)}_${Math.floor(syM / binPx)}`;
            if (!seen.has(keyM)) {
              seen.add(keyM);
              drawArrow(sx, syM, c.vh, -c.vv);
            }
          }
        }
      }
    }

    // Optional body surface dots overlay (when surf.*.dat is also loaded)
    if (bodyPoints && bodyPoints.length > 0) {
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      for (let i = 0; i < bodyPoints.length; i++) {
        const bp = bodyPoints[i];
        if (flow.dim === 3) {
          // Only the elements the slice plane cuts, not the whole body projected onto it
          const bn = slice.plane === "xy" ? bp.z : slice.plane === "xz" ? bp.y : bp.x;
          if (Math.abs(bn - slice.sliceCoord) > 0.6 * (bp.size ?? 0)) continue;
        }
        const bh = slice.plane === "yz" ? bp.y : bp.x;
        const bv = slice.plane === "xy" ? bp.y : bp.z;
        const sx = toScreenX(bh);
        const sy = toScreenY(bv);
        ctx.fillRect(sx - 1.2, sy - 1.2, 2.4, 2.4);
        if (effMirror) {
          const syM = toScreenY(-bv);
          ctx.fillRect(sx - 1.2, syM - 1.2, 2.4, 2.4);
        }
      }
    }

    // Symmetry axis line when axisymmetric mirrored
    if (effMirror) {
      const y0 = toScreenY(0);
      ctx.save();
      ctx.strokeStyle = "rgba(148,163,184,0.75)";
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y0);
      ctx.lineTo(padL + plotW, y0);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Plot frame border
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, plotW, plotH);

    // Axis ticks & labels
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";

    const visHMin = toWorldH(padL);
    const visHMax = toWorldH(padL + plotW);
    const visVMin = toWorldV(padT + plotH);
    const visVMax = toWorldV(padT);

    const drawTicks = (minV: number, maxV: number, count: number) => {
      const span = Math.max(maxV - minV, 1e-9);
      const rawStep = span / count;
      const pow = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / pow;
      const nice = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
      const step = nice * pow;
      const first = Math.ceil(minV / step) * step;
      const ticks: number[] = [];
      for (let v = first; v <= maxV + step * 1e-4 && ticks.length < 20; v += step) {
        ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
      }
      return ticks;
    };

    // X-axis ticks
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const t of drawTicks(visHMin, visHMax, 7)) {
      const sx = toScreenX(t);
      if (sx < padL + 12 || sx > padL + plotW - 12) continue;
      ctx.beginPath();
      ctx.moveTo(sx, padT + plotH);
      ctx.lineTo(sx, padT + plotH + 4);
      ctx.stroke();
      ctx.fillText(Number(t.toPrecision(3)).toString(), sx, padT + plotH + 6);
    }
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(slice.hLabel, padL + plotW / 2, padT + plotH + 20);

    // Y-axis ticks
    ctx.fillStyle = "#cbd5e1";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (const t of drawTicks(visVMin, visVMax, 6)) {
      const sy = toScreenY(t);
      if (sy < padT + 10 || sy > padT + plotH - 10) continue;
      ctx.beginPath();
      ctx.moveTo(padL - 4, sy);
      ctx.lineTo(padL, sy);
      ctx.stroke();
      ctx.fillText(Number(t.toPrecision(3)).toString(), padL - 6, sy);
    }
    ctx.save();
    ctx.fillStyle = "#94a3b8";
    ctx.translate(13, padT + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillText(slice.vLabel, 0, 0);
    ctx.restore();

    // Keep the finished plot so that hovering and live pan/zoom do not redraw every cell
    const base = baseRef.current ?? (baseRef.current = document.createElement("canvas"));
    base.width = canvas.width;
    base.height = canvas.height;
    base.getContext("2d")?.drawImage(canvas, 0, 0);
    baseViewRef.current = renderView;
  }, [
    canvasSize,
    slice,
    colormap,
    logScale,
    colorDomain,
    showVectors,
    showGrid,
    effMirror,
    bodyPoints,
    flow.dim,
    renderView,
    getRenderTransform,
  ]);

  // Fast 60 FPS composite layer: transforms cached plot during pan/zoom + draws hover outline
  useEffect(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !base || !ctx || base.width !== canvas.width) return;

    const bv = baseViewRef.current;
    const sameView =
      view.scale === bv.scale && view.panX === bv.panX && view.panY === bv.panY;

    if (sameView) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(base, 0, 0);
      ctx.restore();
    } else {
      const dpr = window.devicePixelRatio || 1;
      const { padL, padT, plotW, plotH } = getTransform();
      const cx0 = padL + plotW / 2;
      const cy0 = padT + plotH / 2;
      const ratio = view.scale / Math.max(bv.scale, 1e-6);

      // Keep axis frame from base, transform only the interior plot bitmap
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();
      ctx.fillStyle = "#1e293b";
      ctx.fillRect(padL, padT, plotW, plotH);
      ctx.translate(cx0 + view.panX, cy0 + view.panY);
      ctx.scale(ratio, ratio);
      ctx.translate(-(cx0 + bv.panX), -(cy0 + bv.panY));
      ctx.drawImage(
        base,
        padL * dpr,
        padT * dpr,
        plotW * dpr,
        plotH * dpr,
        padL,
        padT,
        plotW,
        plotH
      );
      ctx.restore();
      return;
    }

    const hc = hoveredCellIdx !== null ? slice.cells.find((c) => c.idx === hoveredCellIdx) : null;
    if (!hc) return;
    const { padL, padT, plotW, plotH, pxPerM, toScreenX, toScreenY } = getTransform();
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6;
    ctx.strokeRect(
      toScreenX(hc.h - 0.5 * hc.dh),
      toScreenY(hc.v + 0.5 * hc.dv),
      hc.dh * pxPerM,
      hc.dv * pxPerM
    );
    ctx.restore();
  }, [hoveredCellIdx, view, slice, canvasSize, getTransform]);

  // Pointer handlers (zoom / pan / hover probe)
  const handleWheel = (e: WheelEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    setView((prev) => {
      const nextScale = Math.max(0.4, Math.min(40, prev.scale * factor));
      const ratio = nextScale / prev.scale;
      const padL = 52;
      const padR = 16;
      const padT = 16;
      const padB = 34;
      const plotW = Math.max(50, canvasSize.width - padL - padR);
      const plotH = Math.max(50, canvasSize.height - padT - padB);
      const cx0 = padL + plotW / 2;
      const cy0 = padT + plotH / 2;
      const dx = mx - (cx0 + prev.panX);
      const dy = my - (cy0 + prev.panY);
      return {
        scale: nextScale,
        panX: prev.panX - dx * (ratio - 1),
        panY: prev.panY - dy * (ratio - 1),
      };
    });
  };

  // React attaches wheel listeners as passive, so the page would scroll while zooming
  const wheelRef = useRef(handleWheel);
  wheelRef.current = handleWheel;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => wheelRef.current(e);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      setView((prev) => ({ ...prev, panX: prev.panX + dx, panY: prev.panY + dy }));
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { padL, padT, plotW, plotH, toWorldH, toWorldV } = getTransform();
    if (mx < padL || mx > padL + plotW || my < padT || my > padT + plotH) {
      setHoveredCellIdx(null);
      setProbe(null);
      return;
    }
    const wh = toWorldH(mx);
    const rawWv = toWorldV(my);
    const wv = effMirror && rawWv < 0 ? -rawWv : rawWv;

    // Reverse scan (finest cells first) to pick the exact cell under the cursor
    let hitIdx: number | null = null;
    for (let i = slice.cells.length - 1; i >= 0; i--) {
      const c = slice.cells[i];
      if (
        wh >= c.h - 0.5 * c.dh &&
        wh <= c.h + 0.5 * c.dh &&
        wv >= c.v - 0.5 * c.dv &&
        wv <= c.v + 0.5 * c.dv
      ) {
        hitIdx = c.idx;
        break;
      }
    }
    setHoveredCellIdx(hitIdx);
    if (hitIdx !== null) {
      setProbe(readCellProbe(snap, flow.mapping, hitIdx, activeQuantity, meanMolarMassGmol));
    } else {
      setProbe(null);
    }
  };

  const handleMouseUpOrLeave = () => {
    dragRef.current.active = false;
  };

  const handleExportPng = () => {
    const src = canvasRef.current;
    if (!src) return;
    const out = document.createElement("canvas");
    const barW = 104;
    const hdrH = 34;
    const dpr = window.devicePixelRatio || 1;
    out.width = src.width + Math.round(barW * dpr);
    out.height = src.height + Math.round(hdrH * dpr);
    const ctx = out.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, out.width, out.height);

    // Header text
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 12px sans-serif";
    const title = `${flow.filename} · Step ${snap.timestep} · ${activeMeta?.label ?? activeQuantity}${
      activeMeta?.unit ? ` [${activeMeta.unit}]` : ""
    }${flow.dim === 3 ? ` · ${plane.toUpperCase()} (${normAxisRange.label}=${sliceCoord})` : ""}`;
    ctx.fillText(title, 14, 21);

    // Draw main flowfield
    ctx.drawImage(src, 0, hdrH, canvasSize.width, canvasSize.height);

    // Draw colorbar on the right
    const bx = canvasSize.width + 12;
    const by = hdrH + 18;
    const bw = 18;
    const bh = Math.max(80, canvasSize.height - 54);
    const lut = COLORMAP_LUTS[colormap];
    for (let y = 0; y < bh; y++) {
      const t = 1 - y / Math.max(1, bh - 1);
      ctx.fillStyle = lut[Math.round(t * 255)];
      ctx.fillRect(bx, by + y, bw, 1.5);
    }
    ctx.strokeStyle = "#64748b";
    ctx.strokeRect(bx, by, bw, bh);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "10px monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let k = 0; k <= 4; k++) {
      const frac = k / 4;
      const val = logScale
        ? Math.pow(
            10,
            Math.log10(colorDomain.lo) +
              frac * (Math.log10(colorDomain.hi) - Math.log10(colorDomain.lo))
          )
        : colorDomain.lo + frac * (colorDomain.hi - colorDomain.lo);
      const ty = by + (1 - frac) * bh;
      ctx.fillText(fmtVal(val, 2), bx + bw + 6, ty);
    }

    const link = document.createElement("a");
    link.download = `agora_flow_${activeQuantity}_step${snap.timestep}.png`;
    link.href = out.toDataURL("image/png");
    link.click();
  };

  // Colorbar tick values (5 levels)
  const barTicks = useMemo(() => {
    const ticks: string[] = [];
    for (let k = 4; k >= 0; k--) {
      const frac = k / 4;
      const val = logScale
        ? Math.pow(
            10,
            Math.log10(colorDomain.lo) +
              frac * (Math.log10(colorDomain.hi) - Math.log10(colorDomain.lo))
          )
        : colorDomain.lo + frac * (colorDomain.hi - colorDomain.lo);
      ticks.push(fmtVal(val, 2));
    }
    return ticks;
  }, [colorDomain, logScale]);

  const builtinQuantities = quantities.filter((q) => !q.key.startsWith("raw:"));
  const rawQuantities = quantities.filter((q) => q.key.startsWith("raw:"));

  return (
    <div className="space-y-3">
      {/* Header + Stats */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            {flow.filename}{" "}
            <span className="font-normal text-slate-500">
              · {flow.dim}D · Step {snap.timestep.toLocaleString()} ·{" "}
              {slice.activeCount.toLocaleString()} active cells
              {flow.dim === 3 ? ` (of ${snap.numCells.toLocaleString()} total)` : ""}
            </span>
          </h2>
        </div>
        <div className="flex items-center gap-2">
          {flow.timesteps.length > 1 && (
            <select
              value={safeSnapIdx}
              onChange={(e) => setSnapshotIdx(Number(e.target.value))}
              className="border border-slate-300 rounded px-2 py-1 text-xs bg-white font-mono"
            >
              {flow.timesteps.map((ts, idx) => (
                <option key={`${ts.timestep}-${idx}`} value={idx}>
                  Step {ts.timestep.toLocaleString()}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={resetView}
            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
          >
            Reset View
          </button>
          <button
            type="button"
            onClick={handleExportPng}
            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold"
          >
            Export PNG
          </button>
        </div>
      </div>

      {/* Field Selector & Controls Bar */}
      <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-2.5 text-xs">
        {/* Physical field pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold text-slate-500 mr-1">Field:</span>
          {builtinQuantities.map((q) => {
            const active = activeQuantity === q.key;
            return (
              <button
                key={q.key}
                type="button"
                onClick={() => handleSelectQuantity(q.key)}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors ${
                  active
                    ? "bg-blue-600 text-white border-blue-600 shadow-sm"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {q.shortLabel}
                {q.unit ? ` (${q.unit})` : ""}
              </button>
            );
          })}
          {rawQuantities.length > 0 && (
            <select
              value={activeQuantity.startsWith("raw:") ? activeQuantity : ""}
              onChange={(e) => {
                if (e.target.value) handleSelectQuantity(e.target.value as FlowQuantityKey);
              }}
              className="border border-slate-200 rounded-md px-2 py-1 text-[11px] bg-white text-slate-700"
            >
              <option value="">Raw column…</option>
              {rawQuantities.map((q) => (
                <option key={q.key} value={q.key}>
                  {q.shortLabel}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Display options row */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-slate-100">
          <label className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-500">Colormap</span>
            <select
              value={colormap}
              onChange={(e) => setColormap(e.target.value as ColormapName)}
              className="border border-slate-200 rounded px-1.5 py-0.5 text-[11px] bg-white"
            >
              <option value="inferno">Inferno</option>
              <option value="turbo">Turbo</option>
              <option value="viridis">Viridis</option>
              <option value="plasma">Plasma</option>
              <option value="coolwarm">Coolwarm</option>
            </select>
          </label>

          <div className="inline-flex rounded border border-slate-200 overflow-hidden text-[11px]">
            <button
              type="button"
              onClick={() => setLogScale(false)}
              className={`px-2 py-0.5 font-medium ${
                !logScale ? "bg-slate-800 text-white" : "bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              Linear
            </button>
            <button
              type="button"
              onClick={() => setLogScale(true)}
              className={`px-2 py-0.5 font-medium ${
                logScale ? "bg-slate-800 text-white" : "bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              Log10
            </button>
          </div>

          <div className="inline-flex rounded border border-slate-200 overflow-hidden text-[11px]">
            {(
              [
                { id: "robust", label: "2–98%" },
                { id: "full", label: "Full" },
                { id: "custom", label: "Custom" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setRangeMode(opt.id);
                  if (opt.id === "custom") {
                    setCustomMin(fmtVal(colorDomain.lo, 3));
                    setCustomMax(fmtVal(colorDomain.hi, 3));
                  }
                }}
                className={`px-2 py-0.5 font-medium ${
                  rangeMode === opt.id
                    ? "bg-slate-800 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {rangeMode === "custom" && (
            <div className="flex items-center gap-1 font-mono text-[11px]">
              <input
                type="text"
                value={customMin}
                onChange={(e) => setCustomMin(e.target.value)}
                placeholder="Min"
                className="w-20 border border-slate-200 rounded px-1.5 py-0.5"
              />
              <span className="text-slate-400">–</span>
              <input
                type="text"
                value={customMax}
                onChange={(e) => setCustomMax(e.target.value)}
                placeholder="Max"
                className="w-20 border border-slate-200 rounded px-1.5 py-0.5"
              />
            </div>
          )}

          {slice.hasVectors && (
            <label className="flex items-center gap-1 cursor-pointer text-[11px] text-slate-700">
              <input
                type="checkbox"
                checked={showVectors}
                onChange={(e) => setShowVectors(e.target.checked)}
              />
              <span>Vectors</span>
            </label>
          )}

          <label className="flex items-center gap-1 cursor-pointer text-[11px] text-slate-700">
            <input
              type="checkbox"
              checked={showGrid}
              onChange={(e) => setShowGrid(e.target.checked)}
            />
            <span>Grid</span>
          </label>

          <label className="flex items-center gap-1 cursor-pointer text-[11px] text-slate-700">
            <input
              type="checkbox"
              checked={hideEmpty}
              onChange={(e) => setHideEmpty(e.target.checked)}
            />
            <span>Mask Solid</span>
          </label>

          {canMirrorAxisym && (
            <label className="flex items-center gap-1 cursor-pointer text-[11px] text-blue-700 font-medium">
              <input
                type="checkbox"
                checked={mirrorAxisym}
                onChange={(e) => setMirrorAxisym(e.target.checked)}
              />
              <span>Mirror Axisym (y &lt; 0)</span>
            </label>
          )}
        </div>

        {/* 3D Slice plane selector */}
        {flow.dim === 3 && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100">
            <span className="text-[11px] font-semibold text-slate-600">3D Slice Plane:</span>
            <div className="inline-flex rounded border border-slate-200 overflow-hidden text-[11px]">
              {(
                [
                  { id: "xy", label: "X-Y (Z slice)" },
                  { id: "xz", label: "X-Z (Y slice)" },
                  { id: "yz", label: "Y-Z (X slice)" },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectPlane(p.id)}
                  className={`px-2 py-0.5 font-medium ${
                    plane === p.id
                      ? "bg-blue-600 text-white"
                      : "bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 flex-1 min-w-[200px]">
              <span className="font-mono text-[11px] text-slate-600 whitespace-nowrap">
                {normAxisRange.label} = {sliceCoord.toFixed(3)} m
              </span>
              <input
                type="range"
                min={normAxisRange.min}
                max={normAxisRange.max}
                step={Math.max((normAxisRange.max - normAxisRange.min) / 100, 1e-4)}
                value={sliceCoord}
                onChange={(e) => setSliceCoord(Number(e.target.value))}
                className="flex-1"
              />
            </div>
          </div>
        )}
      </div>

      {/* Main Contour Canvas + Colorbar */}
      <div className="bg-slate-900 border border-slate-700 rounded-lg overflow-hidden shadow-sm">
        <div className="flex">
          <div
            ref={containerRef}
            className="flex-1 h-[470px] xl:h-[540px] relative select-none"
          >
            <canvas
              ref={canvasRef}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUpOrLeave}
              onMouseLeave={() => {
                handleMouseUpOrLeave();
                setHoveredCellIdx(null);
                setProbe(null);
              }}
              onDoubleClick={resetView}
              className="w-full h-full cursor-crosshair block"
            />
            {slice.activeCount === 0 && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="px-4 py-3 rounded-lg bg-slate-950/90 text-slate-200 text-xs text-center max-w-sm">
                  No averaged data in this slice at step {snap.timestep.toLocaleString()}.
                  {snap.timestep === 0
                    ? " flow.0.dat is written before sampling starts: load the flow file with the largest step number."
                    : ""}
                </div>
              </div>
            )}
            <div className="absolute top-2.5 right-3 px-2 py-0.5 rounded bg-slate-950/75 text-slate-300 text-[10px] font-mono pointer-events-none">
              Wheel: Zoom · Drag: Pan · Dbl-click: Reset
            </div>
          </div>

          {/* Right Colorbar */}
          <div className="w-[96px] shrink-0 bg-slate-950 border-l border-slate-800 px-2.5 py-4 flex flex-col items-center justify-between text-slate-200">
            <div className="text-[10px] font-semibold text-center leading-tight text-slate-300">
              {activeMeta?.shortLabel}
              {activeMeta?.unit ? (
                <div className="text-[9px] text-slate-400 font-mono">({activeMeta.unit})</div>
              ) : null}
            </div>
            <div className="flex-1 my-2 flex items-stretch gap-1.5 w-full justify-center">
              <div
                className="w-4 rounded-sm border border-slate-600"
                style={{ background: colormapCssGradient(colormap) }}
              />
              <div className="flex flex-col justify-between text-[10px] font-mono tabular-nums text-slate-300">
                {barTicks.map((t, idx) => (
                  <span key={idx}>{t}</span>
                ))}
              </div>
            </div>
            <div className="text-[9px] font-mono text-slate-500">
              {logScale ? "log10" : "linear"}
            </div>
          </div>
        </div>

        {/* Live Hover Probe HUD */}
        <div className="px-3 py-2 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-300">
          {probe ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-slate-400">
                  ({probe.x.toFixed(3)}, {probe.y.toFixed(3)}
                  {flow.dim === 3 ? `, ${probe.z.toFixed(3)}` : ""}) m
                </span>
                {probe.press !== null && (
                  <span>
                    <b className="text-amber-300">P</b>={fmtVal(probe.press, 3)} Pa
                  </span>
                )}
                {probe.temp !== null && (
                  <span title="Translational temperature (excludes rotational/vibrational modes)">
                    <b className="text-rose-300">T_tr</b>={fmtVal(probe.temp, 1)} K
                  </span>
                )}
                {probe.nrho !== null && (
                  <span>
                    <b className="text-sky-300">n</b>={fmtVal(probe.nrho, 2)} m⁻³
                  </span>
                )}
                {probe.speed !== null && (
                  <span>
                    <b className="text-emerald-300">|V|</b>={fmtVal(probe.speed, 1)} m/s
                  </span>
                )}
                {probe.mach !== null && (
                  <span>
                    <b className="text-violet-300">M</b>={probe.mach.toFixed(2)}
                  </span>
                )}
                {probe.ppc !== null && (
                  <span>
                    <b className="text-slate-200">PPC</b>={probe.ppc.toFixed(1)}
                  </span>
                )}
              </div>
              {activeQuantity.startsWith("raw:") && (
                <span className="text-blue-300">
                  {activeMeta?.shortLabel}={fmtVal(probe.selectedVal, 3)}
                </span>
              )}
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between w-full gap-2 text-slate-400">
              <span>Hover any cell to inspect local pressure, temperature, density, velocity, Mach &amp; PPC.</span>
              <span>
                Min: <b className="text-slate-200">{fmtVal(slice.minVal, 3)}</b> · Median:{" "}
                <b className="text-slate-200">{fmtVal(slice.medianVal, 3)}</b> · Max:{" "}
                <b className="text-slate-200">{fmtVal(slice.maxVal, 3)}</b>
                {activeMeta?.unit ? ` ${activeMeta.unit}` : ""}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
