"use client";

import React, { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { SurfData, BoxRegion, SurfValidation, SurfTransform, EmitFace } from "@/lib/surfParser";

export type CanvasToolMode = "draw" | "edit" | "pan";

type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface Props {
  surfData: SurfData | null;
  domainBox: BoxRegion | null;
  refineRegions: BoxRegion[];
  selectedLevel: number | null;
  onSelectLevel: (lv: number | null) => void;
  onAddBox: (box: {
    xmin: number; xmax: number; ymin: number; ymax: number; cx: number; cy: number;
  }) => void;
  onUpdateBox: (lv: number, next: BoxRegion) => void;
  onDeleteBox: (lv: number) => void;
  toolMode: CanvasToolMode;
  onToolModeChange: (mode: CanvasToolMode) => void;
  nx: number;
  ny: number;
  showGridLines: boolean;
  currentFinestDx: number;
  currentFinestDy: number;
  recDxM: number | null;
  showNormals: boolean;
  transform: SurfTransform;
  isAxisym: boolean;
  showSymmetryAxis: boolean;
  validation: SurfValidation | null;
  fitTrigger: number;
  emitFaces?: EmitFace[];
}

interface ViewState {
  cx: number;
  cy: number;
  scale: number; // pixels per meter
}

interface PendingBox {
  xmin: number; xmax: number; ymin: number; ymax: number;
  screenX: number; screenY: number;
}

interface PillRect {
  level: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragAction =
  | {
      kind: "pan";
      startSx: number;
      startSy: number;
      origView: ViewState;
    }
  | {
      kind: "draw";
      startSx: number;
      startSy: number;
      currSx: number;
      currSy: number;
      clickedLevel: number | null;
    }
  | {
      kind: "move";
      level: number;
      startWx: number;
      startWy: number;
      origBox: BoxRegion;
    }
  | {
      kind: "resize";
      level: number;
      handle: HandleId;
      startWx: number;
      startWy: number;
      origBox: BoxRegion;
    };

type HitResult =
  | { kind: "handle"; level: number; handle: HandleId }
  | { kind: "pill"; level: number }
  | { kind: "edge"; level: number; handle: HandleId }
  | { kind: "interior"; level: number };

const COLORS = ["#2563eb", "#ea580c", "#16a34a", "#dc2626", "#9333ea"];
const HANDLE_SIZE = 7;
const HANDLE_HIT_R = 9;
const EDGE_HIT_T = 6;
const SNAP_PX = 8;
const MIN_SCALE = 1e-2;
const MAX_SCALE = 1e6;

function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / pow10;
  if (norm < 1.5) return 1 * pow10;
  if (norm < 3.5) return 2 * pow10;
  if (norm < 7.5) return 5 * pow10;
  return 10 * pow10;
}

function formatTick(val: number, step: number): string {
  if (Math.abs(val) < step * 1e-6) return "0";
  const abs = Math.abs(val);
  if (abs >= 1e4 || (abs > 0 && abs < 1e-3)) return val.toExponential(1);
  const decimals = Math.max(0, -Math.floor(Math.log10(step)) + 0);
  return val.toFixed(Math.min(4, decimals));
}

function formatDim(val: number): string {
  if (!Number.isFinite(val)) return "0";
  const abs = Math.abs(val);
  if (abs === 0) return "0";
  if (abs < 0.001 || abs >= 10000) return val.toExponential(2);
  return val.toFixed(3);
}

function handleCursor(handle: HandleId, lockSouth: boolean): string {
  if (lockSouth && (handle === "sw" || handle === "se")) return "ew-resize";
  switch (handle) {
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
  }
}

export default function GridCanvas({
  surfData,
  domainBox,
  refineRegions,
  selectedLevel,
  onSelectLevel,
  onAddBox,
  onUpdateBox,
  onDeleteBox,
  toolMode,
  onToolModeChange,
  nx,
  ny,
  showGridLines,
  currentFinestDx,
  currentFinestDy,
  recDxM,
  showNormals,
  transform,
  isAxisym,
  showSymmetryAxis,
  validation,
  fitTrigger,
  emitFaces = [],
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pillRectsRef = useRef<PillRect[]>([]);

  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [view, setView] = useState<ViewState>({ cx: 0, cy: 0, scale: 120 });
  const viewRef = useRef<ViewState>(view);
  viewRef.current = view;

  const [action, setAction] = useState<DragAction | null>(null);
  const actionRef = useRef<DragAction | null>(null);
  actionRef.current = action;

  const [hoverLevel, setHoverLevel] = useState<number | null>(null);
  const [cursorStyle, setCursorStyle] = useState<string>("crosshair");
  const [cursorWorld, setCursorWorld] = useState<[number, number] | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);

  const [pendingBox, setPendingBox] = useState<PendingBox | null>(null);
  const [cx, setCx] = useState(2);
  const [cy, setCy] = useState(2);

  const hasInitialFitRef = useRef(false);
  const prevSurfDataRef = useRef<SurfData | null>(null);
  const prevFitTriggerRef = useRef<number>(fitTrigger);

  // Transform 2D geometry points visually according to scale/rotate around (0, 0)
  const transformedPoints = useMemo(() => {
    const out: Record<number, [number, number]> = {};
    if (!surfData) return out;
    const s = Number.isFinite(transform.scale) && transform.scale > 0 ? transform.scale : 1;
    const deg = Number.isFinite(transform.rotateDeg) ? transform.rotateDeg : 0;
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    for (const [idStr, pt] of Object.entries(surfData.points)) {
      const id = Number(idStr);
      const sx = pt[0] * s;
      const sy = pt[1] * s;
      out[id] = [sx * cos - sy * sin, sx * sin + sy * cos];
    }
    return out;
  }, [surfData, transform.scale, transform.rotateDeg]);

  const allBoxes = useMemo(() => {
    const list: BoxRegion[] = [];
    if (domainBox) list.push(domainBox);
    for (const r of refineRegions) list.push(r);
    return list;
  }, [domainBox, refineRegions]);

  // Keep latest values in refs for native wheel / keyboard listeners
  const latestRef = useRef({
    size,
    pendingBox,
    selectedLevel,
    toolMode,
    isAxisym,
    showSymmetryAxis,
    domainBox,
    refineRegions,
    allBoxes,
  });
  latestRef.current = {
    size,
    pendingBox,
    selectedLevel,
    toolMode,
    isAxisym,
    showSymmetryAxis,
    domainBox,
    refineRegions,
    allBoxes,
  };

  // ResizeObserver for full-size HiDPI canvas
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toScreen = useCallback(
    (wx: number, wy: number, v: ViewState = viewRef.current, s = size): [number, number] => [
      s.width / 2 + (wx - v.cx) * v.scale,
      s.height / 2 - (wy - v.cy) * v.scale,
    ],
    [size]
  );

  const toWorld = useCallback(
    (sx: number, sy: number, v: ViewState = viewRef.current, s = size): [number, number] => [
      v.cx + (sx - s.width / 2) / v.scale,
      v.cy - (sy - s.height / 2) / v.scale,
    ],
    [size]
  );

  const fitToContent = useCallback(() => {
    if (size.width <= 0 || size.height <= 0) return;

    let xmin = Infinity;
    let xmax = -Infinity;
    let ymin = Infinity;
    let ymax = -Infinity;
    let hasContent = false;

    const includePoint = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
      if (y < ymin) ymin = y;
      if (y > ymax) ymax = y;
      hasContent = true;
    };

    for (const pt of Object.values(transformedPoints)) {
      includePoint(pt[0], pt[1]);
    }
    for (const b of allBoxes) {
      includePoint(b.xmin, isAxisym && b.level === 1 ? 0.0 : b.ymin);
      includePoint(b.xmax, b.ymax);
    }

    if (!hasContent) {
      xmin = -1;
      xmax = 1;
      ymin = isAxisym ? 0 : -1;
      ymax = 1;
    } else if (isAxisym && !domainBox) {
      // Center nicely above y = 0 in axisymmetric mode before create_box is defined
      ymin = Math.min(0, ymin);
      ymax = Math.max(ymax, (xmax - xmin) * 0.6, 0.2);
    }

    const dx = Math.max(xmax - xmin, 0.1);
    const dy = Math.max(ymax - ymin, 0.1);
    const padFactor = domainBox ? 1.25 : 2.6;
    const scaleX = size.width / (dx * padFactor);
    const scaleY = size.height / (dy * padFactor);
    const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(scaleX, scaleY)));

    const nextView: ViewState = {
      cx: (xmin + xmax) / 2,
      cy: (ymin + ymax) / 2,
      scale: nextScale,
    };
    setView(nextView);
  }, [size.width, size.height, transformedPoints, allBoxes, isAxisym, domainBox]);

  // Fit on initial mount, when surfData changes, or when fitTrigger increments
  useEffect(() => {
    if (size.width <= 0 || size.height <= 0) return;
    const surfChanged = prevSurfDataRef.current !== surfData;
    const fitTriggered = prevFitTriggerRef.current !== fitTrigger;

    if (!hasInitialFitRef.current || surfChanged || fitTriggered) {
      hasInitialFitRef.current = true;
      prevSurfDataRef.current = surfData;
      prevFitTriggerRef.current = fitTrigger;
      fitToContent();
    }
  }, [size.width, size.height, surfData, fitTrigger, fitToContent]);

  // Non-passive wheel zoom around pointer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const v = viewRef.current;
      const s = latestRef.current.size;
      if (s.width <= 0 || s.height <= 0) return;

      const wx = v.cx + (sx - s.width / 2) / v.scale;
      const wy = v.cy - (sy - s.height / 2) / v.scale;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
      const nextCx = wx - (sx - s.width / 2) / nextScale;
      const nextCy = wy + (sy - s.height / 2) / nextScale;

      setView({ cx: nextCx, cy: nextCy, scale: nextScale });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  // Keyboard shortcuts (ignore inputs)
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      if (e.code === "Space") {
        e.preventDefault();
        setSpaceDown(true);
        return;
      }

      const key = e.key.toLowerCase();
      if (key === "v") {
        onToolModeChange("edit");
      } else if (key === "d" || key === "b") {
        onToolModeChange("draw");
      } else if (key === "h") {
        onToolModeChange("pan");
      } else if (key === "f") {
        fitToContent();
      } else if (e.key === "Escape") {
        if (latestRef.current.pendingBox) {
          setPendingBox(null);
        } else {
          onSelectLevel(null);
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const sel = latestRef.current.selectedLevel;
        if (sel !== null && !latestRef.current.pendingBox) {
          e.preventDefault();
          onDeleteBox(sel);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceDown(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [fitToContent, onDeleteBox, onSelectLevel, onToolModeChange]);

  // Snap world coordinate to Lv.1 cell gridlines (for Lv.2+ boxes) or major coordinate gridlines
  const snapCoord = useCallback(
    (val: number, axis: "x" | "y", isRefine: boolean, bypass = false): number => {
      if (bypass) return val;
      const scale = viewRef.current.scale;
      const snapWorld = SNAP_PX / scale;

      if (isRefine && domainBox) {
        const n = axis === "x" ? nx : ny;
        const origin = axis === "x" ? domainBox.xmin : isAxisym ? 0.0 : domainBox.ymin;
        const maxVal = axis === "x" ? domainBox.xmax : domainBox.ymax;
        if (n > 0 && maxVal > origin) {
          const cellSize = (maxVal - origin) / n;
          const cellPx = cellSize * scale;
          const stride = cellPx >= 6 ? 1 : Math.ceil(6 / Math.max(cellPx, 1e-6));
          const step = cellSize * stride;
          if (val >= origin - snapWorld && val <= maxVal + snapWorld) {
            const snapped = origin + Math.round((val - origin) / step) * step;
            if (Math.abs(snapped - val) <= snapWorld) {
              return Math.min(maxVal, Math.max(origin, snapped));
            }
          }
        }
      }

      const gridStep = niceStep(80 / scale);
      const snapped = Math.round(val / gridStep) * gridStep;
      if (Math.abs(snapped - val) <= snapWorld) {
        return snapped;
      }
      return val;
    },
    [domainBox, nx, ny, isAxisym]
  );

  // Compute draw preview rectangle (screen-to-world with grid snap & axisymmetric constraints)
  const getDrawPreviewBox = useCallback(
    (act: Extract<DragAction, { kind: "draw" }>, bypassSnap = false) => {
      const [rawWx1, rawWy1] = toWorld(act.startSx, act.startSy);
      const [rawWx2, rawWy2] = toWorld(act.currSx, act.currSy);
      const isRefine = Boolean(domainBox);
      const wx1 = snapCoord(rawWx1, "x", isRefine, bypassSnap);
      const wx2 = snapCoord(rawWx2, "x", isRefine, bypassSnap);
      const wy1 = snapCoord(rawWy1, "y", isRefine, bypassSnap);
      const wy2 = snapCoord(rawWy2, "y", isRefine, bypassSnap);
      const snapWorld = SNAP_PX / viewRef.current.scale;

      const xmin = Math.min(wx1, wx2);
      const xmax = Math.max(wx1, wx2);
      let ymin = Math.min(wy1, wy2);
      let ymax = Math.max(wy1, wy2);

      if (isAxisym) {
        if (!domainBox) {
          ymin = 0.0;
          ymax = Math.max(wy1, wy2);
        } else {
          let yA = Math.max(0.0, wy1);
          let yB = Math.max(0.0, wy2);
          if (yA <= snapWorld) yA = 0.0;
          if (yB <= snapWorld) yB = 0.0;
          ymin = Math.min(yA, yB);
          ymax = Math.max(yA, yB);
        }
      } else if (showSymmetryAxis) {
        if (Math.abs(ymin) <= snapWorld) ymin = 0.0;
      }

      return { xmin, xmax, ymin, ymax };
    },
    [toWorld, snapCoord, isAxisym, domainBox, showSymmetryAxis]
  );

  // Hit-testing helper for boxes, handles, edges, label pills
  const hitTest = useCallback(
    (sx: number, sy: number): HitResult | null => {
      const getBoxRect = (box: BoxRegion) => {
        const effYmin = isAxisym && box.level === 1 ? 0.0 : box.ymin;
        const [x1, y1] = toScreen(box.xmin, box.ymax);
        const [x2, y2] = toScreen(box.xmax, effYmin);
        return { x1, y1, x2, y2, lockSouth: isAxisym && box.level === 1 };
      };

      const hitHandlesOrEdges = (box: BoxRegion): HitResult | null => {
        const { x1, y1, x2, y2, lockSouth } = getBoxRect(box);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;

        const handles: [HandleId, number, number][] = [
          ["nw", x1, y1],
          ["n", mx, y1],
          ["ne", x2, y1],
          ["e", x2, my],
          ["se", x2, y2],
          ["sw", x1, y2],
          ["w", x1, my],
        ];
        if (!lockSouth) handles.push(["s", mx, y2]);

        for (const [id, hx, hy] of handles) {
          if (Math.hypot(sx - hx, sy - hy) <= HANDLE_HIT_R) {
            return { kind: "handle", level: box.level, handle: id };
          }
        }

        const withinX = sx >= x1 - EDGE_HIT_T && sx <= x2 + EDGE_HIT_T;
        const withinY = sy >= y1 - EDGE_HIT_T && sy <= y2 + EDGE_HIT_T;
        if (withinY && Math.abs(sy - y1) <= EDGE_HIT_T && sx >= x1 && sx <= x2) {
          return { kind: "edge", level: box.level, handle: "n" };
        }
        if (!lockSouth && withinY && Math.abs(sy - y2) <= EDGE_HIT_T && sx >= x1 && sx <= x2) {
          return { kind: "edge", level: box.level, handle: "s" };
        }
        if (withinX && Math.abs(sx - x1) <= EDGE_HIT_T && sy >= y1 && sy <= y2) {
          return { kind: "edge", level: box.level, handle: "w" };
        }
        if (withinX && Math.abs(sx - x2) <= EDGE_HIT_T && sy >= y1 && sy <= y2) {
          return { kind: "edge", level: box.level, handle: "e" };
        }
        return null;
      };

      // 1. Selected box handles & edges
      const selBox = allBoxes.find((b) => b.level === selectedLevel);
      if (selBox) {
        const hit = hitHandlesOrEdges(selBox);
        if (hit) return hit;
      }

      // 2. Any box's label pill (highest level first)
      for (let i = pillRectsRef.current.length - 1; i >= 0; i--) {
        const p = pillRectsRef.current[i];
        if (sx >= p.x && sx <= p.x + p.w && sy >= p.y && sy <= p.y + p.h) {
          return { kind: "pill", level: p.level };
        }
      }

      // 3. Unselected boxes' handles & edges (highest level first)
      for (let i = allBoxes.length - 1; i >= 0; i--) {
        const b = allBoxes[i];
        if (b.level === selectedLevel) continue;
        const hit = hitHandlesOrEdges(b);
        if (hit) return hit;
      }

      // 4. Box interior (highest level first)
      for (let i = allBoxes.length - 1; i >= 0; i--) {
        const b = allBoxes[i];
        const { x1, y1, x2, y2 } = getBoxRect(b);
        if (sx >= x1 && sx <= x2 && sy >= y1 && sy <= y2) {
          return { kind: "interior", level: b.level };
        }
      }

      return null;
    },
    [allBoxes, selectedLevel, isAxisym, toScreen]
  );

  // Main HiDPI Canvas Draw
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(size.width * dpr);
    const targetH = Math.round(size.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = size.width;
    const h = size.height;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);

    // 1. Auto-scaled engineering coordinate grid
    const [worldLeft, worldTop] = toWorld(0, 0);
    const [worldRight, worldBottom] = toWorld(w, h);
    const step = niceStep(80 / view.scale);
    const startX = Math.floor(worldLeft / step) * step;
    const endX = Math.ceil(worldRight / step) * step;
    const startY = Math.floor(worldBottom / step) * step;
    const endY = Math.ceil(worldTop / step) * step;

    ctx.save();
    ctx.lineWidth = 1;
    for (let x = startX; x <= endX + step * 0.5; x += step) {
      const [sx] = toScreen(x, 0);
      const isOrigin = Math.abs(x) < step * 1e-6;
      ctx.strokeStyle = isOrigin ? "#cbd5e1" : "#f1f5f9";
      ctx.beginPath();
      ctx.moveTo(Math.round(sx) + 0.5, 0);
      ctx.lineTo(Math.round(sx) + 0.5, h);
      ctx.stroke();
    }
    for (let y = startY; y <= endY + step * 0.5; y += step) {
      const [, sy] = toScreen(0, y);
      const isOrigin = Math.abs(y) < step * 1e-6;
      ctx.strokeStyle = isOrigin ? "#cbd5e1" : "#f1f5f9";
      ctx.beginPath();
      ctx.moveTo(0, Math.round(sy) + 0.5);
      ctx.lineTo(w, Math.round(sy) + 0.5);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Axisymmetric y < 0 inactive region mask
    if (isAxisym) {
      const [, y0] = toScreen(0, 0);
      if (y0 < h) {
        const top = Math.max(0, y0);
        ctx.save();
        ctx.fillStyle = "rgba(239, 68, 68, 0.06)";
        ctx.fillRect(0, top, w, h - top);
        if (h - top > 26) {
          ctx.fillStyle = "rgba(185, 28, 28, 0.55)";
          ctx.font = "italic 11px sans-serif";
          ctx.fillText("y < 0 (Inactive in Axisymmetric)", 54, Math.min(h - 14, top + 18));
        }
        ctx.restore();
      }
    }

    // 3. Lv.1 grid lines overlay inside domainBox
    if (showGridLines && domainBox && nx > 0 && ny > 0) {
      const effYmin = isAxisym ? 0.0 : domainBox.ymin;
      const [bx1, by1] = toScreen(domainBox.xmin, domainBox.ymax);
      const [bx2, by2] = toScreen(domainBox.xmax, effYmin);
      const cellPxX = Math.abs(bx2 - bx1) / nx;
      const cellPxY = Math.abs(by2 - by1) / ny;
      const strideX = Math.max(1, Math.ceil(6 / Math.max(cellPxX, 1e-6)));
      const strideY = Math.max(1, Math.ceil(6 / Math.max(cellPxY, 1e-6)));
      const dxWorld = (domainBox.xmax - domainBox.xmin) / nx;
      const dyWorld = (domainBox.ymax - effYmin) / ny;

      ctx.save();
      ctx.strokeStyle = "rgba(100, 116, 139, 0.22)";
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let i = strideX; i < nx; i += strideX) {
        const [sx] = toScreen(domainBox.xmin + i * dxWorld, 0);
        ctx.moveTo(sx, by1);
        ctx.lineTo(sx, by2);
      }
      for (let j = strideY; j < ny; j += strideY) {
        const [, sy] = toScreen(0, effYmin + j * dyWorld);
        ctx.moveTo(bx1, sy);
        ctx.lineTo(bx2, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 4. Symmetry / Axisymmetric y = 0 line
    if (showSymmetryAxis) {
      const [, y0] = toScreen(0, 0);
      if (y0 >= -20 && y0 <= h + 20) {
        ctx.save();
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([8, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(w, y0);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#dc2626";
        ctx.font = "bold 11px sans-serif";
        const axisLabel = isAxisym
          ? "y = 0 (Axisymmetric)"
          : "y = 0 (Symmetry)";
        ctx.fillText(axisLabel, 54, Math.max(14, y0 - 6));
        ctx.restore();
      }
    }

    // 5. Coordinate ruler tick labels (bottom & left)
    ctx.save();
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textBaseline = "middle";
    for (let x = startX; x <= endX + step * 0.5; x += step) {
      const [sx] = toScreen(x, 0);
      if (sx < 46 || sx > w - 24) continue;
      const label = formatTick(x, step);
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(255,255,255,0.82)";
      ctx.fillRect(sx - tw / 2 - 2, h - 18, tw + 4, 13);
      ctx.fillStyle = "#64748b";
      ctx.textAlign = "center";
      ctx.fillText(label, sx, h - 11);
    }
    ctx.textAlign = "left";
    for (let y = startY; y <= endY + step * 0.5; y += step) {
      const [, sy] = toScreen(0, y);
      if (sy < 14 || sy > h - 30) continue;
      const label = formatTick(y, step);
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = "rgba(255,255,255,0.82)";
      ctx.fillRect(4, sy - 6.5, tw + 4, 13);
      ctx.fillStyle = "#64748b";
      ctx.fillText(label, 6, sy);
    }
    ctx.restore();

    // 6. Geometry lines, normals, open points (visually transformed)
    if (surfData) {
      ctx.save();
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      surfData.lines.forEach(([p1, p2]) => {
        const pt1 = transformedPoints[p1];
        const pt2 = transformedPoints[p2];
        if (!pt1 || !pt2) return;
        const [x1, y1] = toScreen(pt1[0], pt1[1]);
        const [x2, y2] = toScreen(pt2[0], pt2[1]);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      });
      ctx.stroke();

      if (showNormals) {
        ctx.strokeStyle = "#059669";
        ctx.fillStyle = "#059669";
        ctx.lineWidth = 1.2;
        const arrowPx = 12;
        const nStep = Math.max(1, Math.floor(surfData.lines.length / 80));

        surfData.lines.forEach(([p1, p2], idx) => {
          if (idx % nStep !== 0) return;
          const pt1 = transformedPoints[p1];
          const pt2 = transformedPoints[p2];
          if (!pt1 || !pt2) return;
          const dx = pt2[0] - pt1[0];
          const dy = pt2[1] - pt1[1];
          const len = Math.hypot(dx, dy);
          if (len < 1e-12) return;

          const sign = transform.invert ? -1 : 1;
          // SPARTA: N = (0,0,1) x (p2-p1) = (-dy, dx)
          const nxNorm = (sign * -dy) / len;
          const nyNorm = (sign * dx) / len;
          const [mx, my] = toScreen((pt1[0] + pt2[0]) / 2, (pt1[1] + pt2[1]) / 2);
          const ex = mx + nxNorm * arrowPx;
          const ey = my - nyNorm * arrowPx;

          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(ex, ey);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(ex, ey, 2, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      if (validation && validation.openPointIds.length > 0) {
        ctx.strokeStyle = "#dc2626";
        ctx.lineWidth = 2;
        validation.openPointIds.forEach((pid) => {
          const pt = transformedPoints[pid];
          if (!pt) return;
          const [sx, sy] = toScreen(pt[0], pt[1]);
          ctx.beginPath();
          ctx.arc(sx, sy, 6, 0, Math.PI * 2);
          ctx.stroke();
        });
      }
      ctx.restore();
    }

    // 7. Boxes, Label Pills, Handles & Axisymmetric Lock Pill
    const nextPillRects: PillRect[] = [];

    const drawBox = (box: BoxRegion, color: string, isDomain: boolean) => {
      const effYmin = isAxisym && isDomain ? 0.0 : box.ymin;
      const [x1, y1] = toScreen(box.xmin, box.ymax);
      const [x2, y2] = toScreen(box.xmax, effYmin);
      const bw = x2 - x1;
      const bh = y2 - y1;
      const isSel = selectedLevel === box.level;
      const isHov = hoverLevel === box.level;
      const lockSouth = isAxisym && isDomain;

      ctx.save();
      if (!isDomain) {
        ctx.fillStyle = isSel ? `${color}30` : `${color}1c`;
        ctx.fillRect(x1, y1, bw, bh);
      } else if (isSel) {
        ctx.fillStyle = "rgba(15, 23, 42, 0.03)";
        ctx.fillRect(x1, y1, bw, bh);
      }

      if (isDomain) ctx.setLineDash([7, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = isSel ? 2.5 : isHov ? 2.2 : isDomain ? 2 : 1.6;
      ctx.strokeRect(x1, y1, bw, bh);
      ctx.setLineDash([]);

      // Highlight active inflow emit faces (fix emit/face) on create_box
      if (isDomain && emitFaces.length > 0) {
        const emitColor = "#059669";
        const drawEmitFace = (face: EmitFace) => {
          ctx.save();
          ctx.strokeStyle = emitColor;
          ctx.fillStyle = emitColor;
          ctx.lineWidth = 4;
          ctx.lineCap = "round";

          let ax1 = x1, ay1 = y1, ax2 = x1, ay2 = y2;
          let dx = 1, dy = 0; // inward unit vector in screen coords
          let labelText = "emit";
          if (face === "xlo") {
            ax1 = x1; ay1 = y1; ax2 = x1; ay2 = y2;
            dx = 1; dy = 0;
            labelText = "emit X-";
          } else if (face === "xhi") {
            ax1 = x2; ay1 = y1; ax2 = x2; ay2 = y2;
            dx = -1; dy = 0;
            labelText = "emit X+";
          } else if (face === "ylo") {
            ax1 = x1; ay1 = y2; ax2 = x2; ay2 = y2;
            dx = 0; dy = -1;
            labelText = "emit Y-";
          } else if (face === "yhi") {
            ax1 = x1; ay1 = y1; ax2 = x2; ay2 = y1;
            dx = 0; dy = 1;
            labelText = "emit Y+";
          } else {
            ctx.restore();
            return;
          }

          // Thick emerald edge
          ctx.beginPath();
          ctx.moveTo(ax1, ay1);
          ctx.lineTo(ax2, ay2);
          ctx.stroke();

          // Inward arrows along edge
          const edgeLen = Math.hypot(ax2 - ax1, ay2 - ay1);
          const count = Math.max(1, Math.min(7, Math.floor(edgeLen / 55)));
          const arrowLen = Math.min(18, Math.max(10, edgeLen * 0.08));
          const headSize = 5;
          ctx.lineWidth = 1.8;

          for (let k = 0; k < count; k++) {
            const t = (k + 0.5) / count;
            const px = ax1 + (ax2 - ax1) * t;
            const py = ay1 + (ay2 - ay1) * t;
            const tx = px + dx * arrowLen;
            const ty = py + dy * arrowLen;

            ctx.beginPath();
            ctx.moveTo(px + dx * 2, py + dy * 2);
            ctx.lineTo(tx, ty);
            ctx.stroke();

            // Arrowhead
            const perpX = -dy;
            const perpY = dx;
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(tx - dx * headSize + perpX * (headSize * 0.65), ty - dy * headSize + perpY * (headSize * 0.65));
            ctx.lineTo(tx - dx * headSize - perpX * (headSize * 0.65), ty - dy * headSize - perpY * (headSize * 0.65));
            ctx.closePath();
            ctx.fill();
          }

          // Compact badge just outside midpoint
          ctx.font = "bold 10px sans-serif";
          const bwLabel = ctx.measureText(labelText).width + 10;
          const bhLabel = 15;
          const midX = (ax1 + ax2) / 2;
          const midY = (ay1 + ay2) / 2;
          const offset = 16;
          let bx = midX - dx * offset - bwLabel / 2;
          let by = midY - dy * offset - bhLabel / 2;
          if (face === "xlo") bx = x1 - bwLabel - 6;
          if (face === "xhi") bx = x2 + 6;
          if (face === "ylo") by = y2 + 6;
          if (face === "yhi") by = y1 - bhLabel - 6;
          bx = Math.max(4, Math.min(w - bwLabel - 4, bx));
          by = Math.max(4, Math.min(h - bhLabel - 24, by));

          ctx.fillStyle = emitColor;
          ctx.beginPath();
          ctx.roundRect(bx, by, bwLabel, bhLabel, 7);
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(labelText, bx + bwLabel / 2, by + bhLabel / 2 + 0.5);

          ctx.restore();
        };

        emitFaces.forEach(drawEmitFace);
      }

      // Label pill at top-left
      const label = isDomain ? "create_box (Lv.1)" : `Lv.${box.level} (${box.cx}×${box.cy})`;
      ctx.font = "bold 11px sans-serif";
      const tw = ctx.measureText(label).width;
      const pillW = tw + 12;
      const pillH = 19;
      const pillX = Math.max(4, Math.min(w - pillW - 4, x1));
      const pillY = Math.max(4, Math.min(h - pillH - 24, y1 - pillH - 2));

      ctx.fillStyle = isSel ? color : "#ffffff";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isSel ? "#ffffff" : color;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(label, pillX + 6, pillY + pillH / 2 + 0.5);

      nextPillRects.push({ level: box.level, x: pillX, y: pillY, w: pillW, h: pillH });

      // Lock pill on bottom edge for axisymmetric Lv.1 create_box
      if (lockSouth) {
        const lockLabel = "y = 0";
        ctx.font = "bold 10px sans-serif";
        const ltw = ctx.measureText(lockLabel).width;
        const lpw = ltw + 12;
        const lph = 16;
        const lpx = (x1 + x2) / 2 - lpw / 2;
        const lpy = y2 - lph / 2;
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.roundRect(lpx, lpy, lpw, lph, 8);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lockLabel, lpx + lpw / 2, lpy + lph / 2 + 0.5);
      }

      // 8 resize handles (skip 's' if lockSouth)
      if (isSel || isHov) {
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const handles: [HandleId, number, number][] = [
          ["nw", x1, y1],
          ["n", mx, y1],
          ["ne", x2, y1],
          ["e", x2, my],
          ["se", x2, y2],
          ["sw", x1, y2],
          ["w", x1, my],
        ];
        if (!lockSouth) handles.push(["s", mx, y2]);

        for (const [, hx, hy] of handles) {
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = color;
          ctx.lineWidth = isSel ? 2 : 1.5;
          ctx.fillRect(hx - HANDLE_SIZE / 2, hy - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
          ctx.strokeRect(hx - HANDLE_SIZE / 2, hy - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
        }
      }

      ctx.restore();
    };

    if (domainBox) drawBox(domainBox, "#0f172a", true);
    refineRegions.forEach((r, i) => drawBox(r, COLORS[i % COLORS.length], false));
    pillRectsRef.current = nextPillRects;

    // 8. Pending box awaiting split ratio
    if (pendingBox) {
      const [x1, y1] = toScreen(pendingBox.xmin, pendingBox.ymax);
      const [x2, y2] = toScreen(pendingBox.xmax, pendingBox.ymin);
      ctx.save();
      ctx.fillStyle = "rgba(59, 130, 246, 0.2)";
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 2]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.restore();
    }

    // 9. Active draw drag preview (snapped/constrained to y = 0 in axisymmetric mode)
    if (action?.kind === "draw" && Math.hypot(action.currSx - action.startSx, action.currSy - action.startSy) > 4) {
      const prev = getDrawPreviewBox(action);
      const [x1, y1] = toScreen(prev.xmin, prev.ymax);
      const [x2, y2] = toScreen(prev.xmax, prev.ymin);
      ctx.save();
      ctx.fillStyle = !domainBox ? "rgba(15, 23, 42, 0.08)" : "rgba(37, 99, 235, 0.14)";
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
      ctx.strokeStyle = !domainBox ? "#0f172a" : "#2563eb";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.restore();
    }
  }, [
    size,
    view,
    surfData,
    transformedPoints,
    domainBox,
    refineRegions,
    selectedLevel,
    hoverLevel,
    action,
    pendingBox,
    showNormals,
    transform.invert,
    showSymmetryAxis,
    isAxisym,
    showGridLines,
    nx,
    ny,
    validation,
    emitFaces,
    toScreen,
    toWorld,
    getDrawPreviewBox,
  ]);

  const getLocalPos = (e: React.MouseEvent): [number, number] => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (pendingBox) return;
    const [sx, sy] = getLocalPos(e);

    // Pan: middle button, right button, Space+drag, or pan tool
    if (e.button === 1 || e.button === 2 || spaceDown || toolMode === "pan") {
      e.preventDefault();
      setAction({ kind: "pan", startSx: sx, startSy: sy, origView: { ...viewRef.current } });
      setCursorStyle("grabbing");
      return;
    }

    if (e.button !== 0) return;

    const [wx, wy] = toWorld(sx, sy);
    const hit = hitTest(sx, sy);

    if (hit) {
      const targetBox = allBoxes.find((b) => b.level === hit.level);
      if (targetBox) {
        if (hit.kind === "handle" || hit.kind === "edge") {
          onSelectLevel(hit.level);
          setAction({
            kind: "resize",
            level: hit.level,
            handle: hit.handle,
            startWx: wx,
            startWy: wy,
            origBox: { ...targetBox },
          });
          setCursorStyle(handleCursor(hit.handle, isAxisym && hit.level === 1));
          return;
        }
        if (hit.kind === "pill") {
          onSelectLevel(hit.level);
          setAction({
            kind: "move",
            level: hit.level,
            startWx: wx,
            startWy: wy,
            origBox: { ...targetBox },
          });
          setCursorStyle("move");
          return;
        }
        if (hit.kind === "interior") {
          if (toolMode === "edit") {
            onSelectLevel(hit.level);
            setAction({
              kind: "move",
              level: hit.level,
              startWx: wx,
              startWy: wy,
              origBox: { ...targetBox },
            });
            setCursorStyle("move");
            return;
          }
          // In draw mode, allow drawing a nested box; if it's just a click (<4px), select the box
          setAction({
            kind: "draw",
            startSx: sx,
            startSy: sy,
            currSx: sx,
            currSy: sy,
            clickedLevel: hit.level,
          });
          return;
        }
      }
    }

    // Empty space
    if (toolMode === "draw") {
      setAction({
        kind: "draw",
        startSx: sx,
        startSy: sy,
        currSx: sx,
        currSy: sy,
        clickedLevel: null,
      });
    } else {
      onSelectLevel(null);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const [sx, sy] = getLocalPos(e);
    const [wx, wy] = toWorld(sx, sy);
    setCursorWorld([wx, wy]);

    const act = actionRef.current;
    if (act) {
      if (act.kind === "pan") {
        const dx = sx - act.startSx;
        const dy = sy - act.startSy;
        setView({
          cx: act.origView.cx - dx / act.origView.scale,
          cy: act.origView.cy + dy / act.origView.scale,
          scale: act.origView.scale,
        });
        return;
      }

      if (act.kind === "draw") {
        setAction({ ...act, currSx: sx, currSy: sy });
        return;
      }

      const snapWorld = SNAP_PX / viewRef.current.scale;
      const minWorld = Math.max(1e-5, 6 / viewRef.current.scale);
      const dwx = wx - act.startWx;
      const dwy = wy - act.startWy;
      const bypassSnap = e.altKey;

      if (act.kind === "move") {
        const orig = act.origBox;
        const isRefine = orig.level > 1;
        const width = Math.max(orig.xmax - orig.xmin, minWorld);
        const height = Math.max(orig.ymax - orig.ymin, minWorld);
        let xmin = orig.xmin + dwx;
        let xmax = orig.xmax + dwx;
        let ymin = orig.ymin + dwy;
        let ymax = orig.ymax + dwy;

        // Magnetic snap to gridlines on X (whichever edge is closer)
        const snapXmin = snapCoord(xmin, "x", isRefine, bypassSnap);
        const snapXmax = snapCoord(xmax, "x", isRefine, bypassSnap);
        const dXmin = Math.abs(snapXmin - xmin);
        const dXmax = Math.abs(snapXmax - xmax);
        if (dXmin > 0 || dXmax > 0) {
          if (dXmin > 0 && (dXmax === 0 || dXmin <= dXmax)) {
            xmin = snapXmin;
            xmax = snapXmin + width;
          } else if (dXmax > 0) {
            xmax = snapXmax;
            xmin = snapXmax - width;
          }
        }

        if (isAxisym && orig.level === 1) {
          // Axisymmetric create_box moves horizontally along X only
          ymin = 0.0;
          ymax = orig.ymax;
        } else {
          // Magnetic snap to gridlines on Y (whichever edge is closer)
          const snapYmin = snapCoord(ymin, "y", isRefine, bypassSnap);
          const snapYmax = snapCoord(ymax, "y", isRefine, bypassSnap);
          const dYmin = Math.abs(snapYmin - ymin);
          const dYmax = Math.abs(snapYmax - ymax);
          if (dYmin > 0 || dYmax > 0) {
            if (dYmin > 0 && (dYmax === 0 || dYmin <= dYmax)) {
              ymin = snapYmin;
              ymax = snapYmin + height;
            } else if (dYmax > 0) {
              ymax = snapYmax;
              ymin = snapYmax - height;
            }
          }

          if (isAxisym && orig.level > 1) {
            if (ymin <= snapWorld) {
              ymin = 0.0;
              ymax = height;
            }
            if (ymin < 0.0) {
              ymin = 0.0;
              ymax = height;
            }
          } else if (showSymmetryAxis && Math.abs(ymin) <= snapWorld) {
            ymin = 0.0;
            ymax = height;
          }
        }

        onUpdateBox(act.level, { ...orig, xmin, xmax, ymin, ymax });
        return;
      }

      if (act.kind === "resize") {
        const orig = act.origBox;
        const isRefine = orig.level > 1;
        const lockSouth = isAxisym && orig.level === 1;
        let { xmin, xmax, ymin, ymax } = orig;
        const hnd = act.handle;

        if (hnd.includes("w")) {
          const snapped = snapCoord(orig.xmin + dwx, "x", isRefine, bypassSnap);
          xmin = Math.min(snapped, orig.xmax - minWorld);
        }
        if (hnd.includes("e")) {
          const snapped = snapCoord(orig.xmax + dwx, "x", isRefine, bypassSnap);
          xmax = Math.max(snapped, orig.xmin + minWorld);
        }
        if (hnd.includes("n")) {
          const snapped = snapCoord(orig.ymax + dwy, "y", isRefine, bypassSnap);
          ymax = Math.max(snapped, (lockSouth ? 0.0 : orig.ymin) + minWorld);
        }

        if (lockSouth) {
          ymin = 0.0;
          ymax = Math.max(ymax, minWorld);
        } else if (hnd.includes("s")) {
          let nextYmin = snapCoord(orig.ymin + dwy, "y", isRefine, bypassSnap);
          nextYmin = Math.min(nextYmin, orig.ymax - minWorld);
          if (isAxisym) {
            if (nextYmin <= snapWorld) nextYmin = 0.0;
            nextYmin = Math.max(0.0, nextYmin);
          } else if (showSymmetryAxis && Math.abs(nextYmin) <= snapWorld) {
            nextYmin = 0.0;
          }
          ymin = Math.min(nextYmin, orig.ymax - minWorld);
        }

        onUpdateBox(act.level, { ...orig, xmin, xmax, ymin, ymax });
        return;
      }
    }

    // Hover hit-testing & cursor feedback
    if (spaceDown || toolMode === "pan") {
      setHoverLevel(null);
      setCursorStyle("grab");
      return;
    }

    const hit = hitTest(sx, sy);
    if (hit) {
      setHoverLevel(hit.level);
      if (hit.kind === "handle" || hit.kind === "edge") {
        setCursorStyle(handleCursor(hit.handle, isAxisym && hit.level === 1));
      } else if (hit.kind === "pill") {
        setCursorStyle("move");
      } else if (hit.kind === "interior") {
        setCursorStyle(toolMode === "edit" ? "move" : "crosshair");
      }
    } else {
      setHoverLevel(null);
      setCursorStyle(toolMode === "draw" ? "crosshair" : "default");
    }
  };

  const finishInteraction = (e?: React.MouseEvent) => {
    const act = actionRef.current;
    if (!act) return;

    if (act.kind === "draw") {
      const dist = Math.hypot(act.currSx - act.startSx, act.currSy - act.startSy);
      if (dist < 4) {
        onSelectLevel(act.clickedLevel);
      } else {
        const box = getDrawPreviewBox(act, Boolean(e?.altKey));
        const minSize = Math.max(1e-5, 6 / viewRef.current.scale);
        if (box.xmax - box.xmin > minSize && box.ymax - box.ymin > minSize) {
          if (!domainBox) {
            onAddBox({ ...box, cx: 1, cy: 1 });
          } else {
            const sx = e ? getLocalPos(e)[0] : act.currSx;
            const sy = e ? getLocalPos(e)[1] : act.currSy;
            setCx(2);
            setCy(2);
            setPendingBox({
              ...box,
              screenX: Math.max(8, Math.min(sx, size.width - 260)),
              screenY: Math.max(8, Math.min(sy, size.height - 240)),
            });
          }
        }
      }
    }

    setAction(null);
    if (spaceDown || toolMode === "pan") setCursorStyle("grab");
    else setCursorStyle(toolMode === "draw" ? "crosshair" : "default");
  };

  const activeDimText = useMemo(() => {
    if (!action) return null;
    if (action.kind === "draw") {
      const b = getDrawPreviewBox(action);
      return `Box: ${formatDim(b.xmax - b.xmin)} × ${formatDim(b.ymax - b.ymin)} m`;
    }
    if (action.kind === "move" || action.kind === "resize") {
      const b = allBoxes.find((x) => x.level === action.level);
      if (b) {
        const ly = b.ymax - (isAxisym && b.level === 1 ? 0.0 : b.ymin);
        return `Lv.${b.level}: ${formatDim(b.xmax - b.xmin)} × ${formatDim(ly)} m`;
      }
    }
    return null;
  }, [action, allBoxes, getDrawPreviewBox, isAxisym]);

  const nextDx = currentFinestDx / Math.max(cx, 1);
  const nextDy = currentFinestDy / Math.max(cy, 1);
  const meetsMfp = recDxM ? Math.max(nextDx, nextDy) <= recDxM : null;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none bg-white"
      onContextMenu={(e) => e.preventDefault()}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        style={{ cursor: cursorStyle }}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={(e) => finishInteraction(e)}
        onMouseLeave={() => {
          setCursorWorld(null);
          if (actionRef.current) finishInteraction();
        }}
      />

      {/* Bottom-left Live HUD */}
      <div className="pointer-events-none absolute bottom-6 left-2 z-10 flex flex-wrap items-center gap-2 rounded bg-white/90 border border-slate-200 px-2 py-1 text-[11px] font-mono text-slate-700 shadow-sm">
        <span>
          X: {cursorWorld ? cursorWorld[0].toFixed(3) : "--"}  Y:{" "}
          {cursorWorld ? cursorWorld[1].toFixed(3) : "--"}
        </span>
        <span className="text-slate-300">|</span>
        <span>{Math.round(view.scale)} px/m</span>
        {activeDimText && (
          <>
            <span className="text-slate-300">|</span>
            <span className="text-blue-700 font-semibold">{activeDimText}</span>
          </>
        )}
        <span className="text-slate-300 hidden xl:inline">|</span>
        <span className="text-slate-500 font-sans hidden xl:inline">
          Wheel: Zoom · Space/Mid: Pan · V: Edit · D: Draw · Alt: Free · F: Fit · Del: Delete
        </span>
      </div>

      {/* Refinement Ratio Popover */}
      {pendingBox && (
        <div
          style={{ left: pendingBox.screenX, top: pendingBox.screenY }}
          className="absolute z-20 w-60 p-3 bg-white border border-gray-300 rounded-lg shadow-xl text-xs space-y-2"
        >
          <div className="font-bold text-gray-800">
            Level {refineRegions.length + 2} Refinement Ratio
          </div>

          <div className="flex gap-1">
            {[[2, 2], [3, 3], [4, 4], [2, 4]].map(([px, py]) => (
              <button
                key={`${px}x${py}`}
                type="button"
                onClick={() => { setCx(px); setCy(py); }}
                className={`px-2 py-1 rounded border ${
                  cx === px && cy === py ? "bg-blue-600 text-white border-blue-600" : "bg-gray-100"
                }`}
              >
                {px}×{py}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label>
              Cx:
              <input
                type="number" min={1} max={16} value={cx}
                onChange={(e) => setCx(Math.max(1, Math.min(16, Number(e.target.value) || 1)))}
                className="w-full border rounded px-1 py-0.5 mt-0.5"
              />
            </label>
            <label>
              Cy:
              <input
                type="number" min={1} max={16} value={cy}
                onChange={(e) => setCy(Math.max(1, Math.min(16, Number(e.target.value) || 1)))}
                className="w-full border rounded px-1 py-0.5 mt-0.5"
              />
            </label>
          </div>

          <div className="p-2 bg-gray-50 rounded space-y-0.5">
            <div>Resulting Δx: <b>{nextDx.toExponential(2)} m</b></div>
            <div>Resulting Δy: <b>{nextDy.toExponential(2)} m</b></div>
            {meetsMfp !== null && (
              <div className={meetsMfp ? "text-green-600 font-semibold" : "text-amber-600 font-semibold"}>
                {meetsMfp
                  ? "✓ Meets λ/3 criterion"
                  : `⚠ Larger than recommended Δx (${recDxM?.toExponential(2)} m)`}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-1 pt-1">
            <button
              type="button"
              onClick={() => setPendingBox(null)}
              className="px-2.5 py-1 bg-gray-200 rounded hover:bg-gray-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onAddBox({
                  xmin: pendingBox.xmin,
                  xmax: pendingBox.xmax,
                  ymin: pendingBox.ymin,
                  ymax: pendingBox.ymax,
                  cx,
                  cy,
                });
                setPendingBox(null);
              }}
              className="px-2.5 py-1 bg-blue-600 text-white rounded hover:bg-blue-700"
            >
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
