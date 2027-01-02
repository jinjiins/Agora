"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { Dimension } from "@/lib/surfParser";
import {
  AeroInputs,
  AeroSummary,
  ParsedSurfDump,
  SurfColumnMapping,
  computeAeroSummary,
  ScriptFreestream,
  parseScriptFreestream,
  detectSurfColumnMapping,
  exportSurfMetricsCsv,
  generateSampleSurfDump,
  parseSpartaSurfDump,
} from "@/lib/surfResultsParser";
import {
  ParsedFlowField,
  generateSampleFlowDump,
  parseSpartaFlowDump,
} from "@/lib/flowFieldParser";
import FlowFieldViewer from "./FlowFieldViewer";

export interface FreestreamSeed {
  dim: Dimension;
  isAxisym: boolean;
  rhoKgM3: number;
  velocityMs: number;
  aoaDeg: number;
  aoaPlane: "xy" | "xz";
  charLengthM: number;
  meanMolarMassGmol?: number;
}

interface Props {
  freestream: FreestreamSeed;
}

function fmtSci(val: number | null, digits = 3): string {
  if (val === null || !Number.isFinite(val)) return "--";
  const abs = Math.abs(val);
  if (abs === 0) return "0";
  if (abs >= 0.01 && abs < 1000) return val.toFixed(digits);
  return val.toExponential(digits - 1);
}

function fmtHeat(wm2: number | null): string {
  if (wm2 === null || !Number.isFinite(wm2)) return "--";
  if (Math.abs(wm2) >= 1e6) return `${(wm2 / 1e6).toFixed(2)} MW/m²`;
  if (Math.abs(wm2) >= 1e3) return `${(wm2 / 1e3).toFixed(2)} kW/m²`;
  return `${wm2.toFixed(1)} W/m²`;
}

function heatColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  // Blue -> Cyan -> Amber -> Red
  const r = c < 0.5 ? Math.round(37 + (245 - 37) * (c * 2)) : Math.round(245 + (220 - 245) * ((c - 0.5) * 2));
  const g = c < 0.5 ? Math.round(99 + (158 - 99) * (c * 2)) : Math.round(158 + (38 - 158) * ((c - 0.5) * 2));
  const b = c < 0.5 ? Math.round(235 + (11 - 235) * (c * 2)) : Math.round(11 + (38 - 11) * ((c - 0.5) * 2));
  return `rgb(${r}, ${g}, ${b})`;
}

function SurfaceColorPlot({
  summary,
  metric,
  zUp = false,
  aoaDeg = 0,
}: {
  summary: AeroSummary;
  metric: "cp" | "heat";
  zUp?: boolean;
  aoaDeg?: number;
}) {
  const { bounds, elements } = summary;
  const dx = Math.max(bounds.xmax - bounds.xmin, 1e-6);
  const vMin = zUp ? bounds.zmin : bounds.ymin;
  const vMax = zUp ? bounds.zmax : bounds.ymax;
  const dv = Math.max(vMax - vMin, 1e-6);
  const pad = 0.16;
  const vbW = dx * (1 + 2 * pad);
  const vbH = dv * (1 + 2 * pad);
  const cxMid = (bounds.xmin + bounds.xmax) / 2;
  const cvMid = (vMin + vMax) / 2;

  const values = elements
    .map((e) => (metric === "cp" ? e.cp : e.heatFlux))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const minV = values.length ? values.reduce((a, v) => Math.min(a, v)) : 0;
  const maxV = values.length ? values.reduce((a, v) => Math.max(a, v)) : 1;
  const span = Math.max(maxV - minV, 1e-18);

  const svgW = 480;
  const svgH = 260;
  const scale = Math.min((svgW - 40) / vbW, (svgH - 40) / vbH);

  const toX = (x: number) => svgW / 2 + (x - cxMid) * scale;
  const toV = (v: number) => svgH / 2 - (v - cvMid) * scale;

  return (
    <div className="space-y-1.5">
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="w-full h-[240px] rounded border border-slate-200 bg-slate-50"
      >
        {/* Freestream arrow indicator (rotated by -aoaDeg since SVG Y points down) */}
        <g opacity={0.6}>
          <g transform={`rotate(${-aoaDeg} 38 26)`}>
            <line x1={18} y1={26} x2={58} y2={26} stroke="#475569" strokeWidth={1.8} />
            <polygon points="58,26 51,22 51,30" fill="#475569" />
          </g>
          <text x={14} y={14} fontSize={10} fill="#475569" fontFamily="sans-serif">
            V∞ ({zUp ? "X-Z" : "X-Y"}{Math.abs(aoaDeg) > 1e-3 ? `, α=${aoaDeg}°` : ""})
          </text>
        </g>

        {elements.map((e) => {
          const val = metric === "cp" ? e.cp : e.heatFlux;
          const norm = val !== null ? (val - minV) / span : 0;
          const vCoord = zUp ? e.cz : e.cy;
          return (
            <circle
              key={e.id}
              cx={toX(e.cx)}
              cy={toV(vCoord)}
              r={elements.length > 400 ? 2.2 : 3.6}
              fill={heatColor(norm)}
              opacity={0.92}
            >
              <title>
                #{e.id} ({e.cx.toFixed(3)}, {vCoord.toFixed(3)}){" "}
                {metric === "cp"
                  ? `Cp=${e.cp?.toFixed(3) ?? "--"}`
                  : `q=${fmtHeat(e.heatFlux)}`}
              </title>
            </circle>
          );
        })}
      </svg>

      <div className="flex items-center justify-between text-[10px] text-slate-600 font-mono tabular-nums">
        <span>{metric === "cp" ? fmtSci(minV, 2) : fmtHeat(minV)}</span>
        <div
          className="flex-1 mx-2 h-2 rounded-full"
          style={{
            background: "linear-gradient(to right, rgb(37,99,235), rgb(245,158,11), rgb(220,38,38))",
          }}
        />
        <span>{metric === "cp" ? fmtSci(maxV, 2) : fmtHeat(maxV)}</span>
      </div>
    </div>
  );
}

// JavaScript strings hold about 536 million characters; longer files read back as empty text
const MAX_TEXT_BYTES = 500 * 1024 * 1024;
const READ_ERROR =
  "The browser could not read this file. Text dumps over 500 MB exceed its limit.";

export default function ResultsAeroPanel({ freestream }: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const flowInputRef = useRef<HTMLInputElement>(null);
  const scriptInputRef = useRef<HTMLInputElement>(null);
  const [viewMode, setViewMode] = useState<"surface" | "flow">("surface");
  const [dump, setDump] = useState<ParsedSurfDump | null>(null);
  const [flowDump, setFlowDump] = useState<ParsedFlowField | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [snapshotIdx, setSnapshotIdx] = useState(0);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loadedScript, setLoadedScript] = useState<{
    filename: string;
    fs: ScriptFreestream;
  } | null>(null);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [meanMolarMassGmol, setMeanMolarMassGmol] = useState<number>(28.96);

  const [inputs, setInputs] = useState<AeroInputs>(() => ({
    dim: freestream.dim,
    isAxisym: freestream.isAxisym,
    rhoKgM3: freestream.rhoKgM3,
    velocityMs: freestream.velocityMs,
    aoaDeg: freestream.aoaDeg,
    aoaPlane: freestream.aoaPlane,
    refArea: freestream.isAxisym
      ? Math.PI * Math.pow(freestream.charLengthM / 2, 2)
      : freestream.charLengthM,
    refLength: freestream.charLengthM,
    refSpan: freestream.charLengthM,
    momentOrigin: [0, 0, 0],
    forceIsPerArea: false,
    symmetryFactor: 1,
  }));

  const [mapping, setMapping] = useState<SurfColumnMapping>({
    idCol: null,
    fxCol: null,
    fyCol: null,
    fzCol: null,
    pressCol: null,
    heatCol: null,
    countCol: null,
  });

  const [xAxisMode, setXAxisMode] = useState<"x" | "theta">("x");
  const [plotMetric, setPlotMetric] = useState<"cp" | "heat">("cp");

  const applyScriptFreestream = (fs: ScriptFreestream, filename?: string) => {
    setMeanMolarMassGmol(fs.meanMolarMassGmol);
    if (filename) setLoadedScript({ filename, fs });
    setScriptError(null);
    setInputs((prev) => {
      const next: AeroInputs = {
        ...prev,
        rhoKgM3: fs.rhoKgM3,
        velocityMs: fs.velocityMs,
        aoaDeg: fs.aoaDeg,
        aoaPlane: fs.aoaPlane,
        isAxisym: prev.dim === 2 && fs.isAxisym,
      };
      if (!activeSnapshot) return next;
      const s = computeAeroSummary(activeSnapshot, mapping, next);
      return { ...next, refArea: Number(s.autoRefAreaFrontal.toPrecision(5)) };
    });
  };

  const loadDumpText = (
    text: string,
    filename: string,
    axisymOverride?: boolean,
    script?: { filename: string; fs: ScriptFreestream }
  ) => {
    const parsed = parseSpartaSurfDump(text, filename);
    if (parsed.timesteps.length === 0) {
      setParseError("No valid SPARTA surface elements found. Expected `ITEM: SURFS` or a headered table.");
      return;
    }
    setParseError(null);
    const lastIdx = parsed.timesteps.length - 1;
    const snap = parsed.timesteps[lastIdx];
    const autoMap = detectSurfColumnMapping(snap.columns, parsed.dim);
    // Keep Tab 3 self-contained: use incoming or already-loaded in.sparta, else preserve current Tab 3 values
    const activeScriptFs = script?.fs ?? loadedScript?.fs ?? null;
    if (script) {
      setLoadedScript(script);
      setMeanMolarMassGmol(script.fs.meanMolarMassGmol);
      setScriptError(null);
    }
    const nextAxisym =
      axisymOverride ??
      (parsed.dim === 2 && (activeScriptFs ? activeScriptFs.isAxisym : inputs.isAxisym));

    // Compute initial auto reference area from the geometry itself
    const tempInputs: AeroInputs = {
      ...inputs,
      dim: parsed.dim,
      isAxisym: nextAxisym,
      rhoKgM3: activeScriptFs ? activeScriptFs.rhoKgM3 : inputs.rhoKgM3,
      velocityMs: activeScriptFs ? activeScriptFs.velocityMs : inputs.velocityMs,
      aoaDeg: activeScriptFs ? activeScriptFs.aoaDeg : inputs.aoaDeg,
      aoaPlane: activeScriptFs ? activeScriptFs.aoaPlane : inputs.aoaPlane,
    };
    const previewSummary = computeAeroSummary(snap, autoMap, tempInputs);

    setDump(parsed);
    setSnapshotIdx(lastIdx);
    setMapping(autoMap);
    setInputs({
      ...tempInputs,
      refArea: Number(previewSummary.autoRefAreaFrontal.toPrecision(5)),
      refLength: Number(previewSummary.autoRefLength.toPrecision(5)),
      refSpan: Number(previewSummary.autoRefSpan.toPrecision(5)),
    });
    setViewMode("surface");
  };

  const loadFlowText = (text: string, filename: string) => {
    const parsed = parseSpartaFlowDump(text, filename);
    if (parsed.timesteps.length === 0) {
      setFlowError("No valid SPARTA grid cells found. Expected `ITEM: CELLS` in flow.*.dat.");
      return;
    }
    setFlowError(null);
    setFlowDump(parsed);
    setViewMode("flow");
  };

  const handleFlowFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_TEXT_BYTES) {
      setFlowError(READ_ERROR);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        loadFlowText(reader.result, file.name);
      }
    };
    reader.onerror = () => setFlowError(READ_ERROR);
    reader.readAsText(file);
  };

  const handleLoadSampleFlow = () => {
    const useAxisym = inputs.dim === 2 && inputs.isAxisym;
    const sampleText = generateSampleFlowDump(useAxisym);
    loadFlowText(
      sampleText,
      useAxisym ? "sample_axisym_flow.2000.dat" : "sample_cyl_flow.2000.dat"
    );
    if (flowInputRef.current) flowInputRef.current.value = "";
  };

  const handleDropFile = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    if (files.some((f) => f.size > MAX_TEXT_BYTES)) {
      setFlowError(READ_ERROR);
      return;
    }
    // Read everything first: the freestream in in.sparta must be known before the
    // surface file is normalised, whatever order the files arrive in.
    Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })))
      .then((items) => {
        const isFlow = (t: string) => t.slice(0, 4000).includes("ITEM: CELLS");
        const isScript = (t: string) =>
          !t.startsWith("ITEM:") && t.includes("vstream") && t.includes("nrho");
        const script = items.find((it) => isScript(it.text));
        const fs = script ? parseScriptFreestream(script.text) : null;
        const surf = items.find((it) => !isFlow(it.text) && !isScript(it.text));
        const flow = items.find((it) => isFlow(it.text));

        if (script && !fs) {
          setScriptError("Could not read vstream, nrho and mixture fractions from this file.");
        }
        if (surf) {
          loadDumpText(
            surf.text,
            surf.name,
            undefined,
            script && fs ? { filename: script.name, fs } : undefined
          );
        } else if (script && fs) {
          applyScriptFreestream(fs, script.name);
        }
        if (flow) loadFlowText(flow.text, flow.name);
      })
      .catch(() => setFlowError(READ_ERROR));
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadDumpText(String(reader.result), file.name);
    reader.readAsText(file);
  };

  // The dump carries no freestream data: reading in.sparta sets ρ, V, AoA, and molar mass (for Mach).
  const handleScriptChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const fs = parseScriptFreestream(String(reader.result));
      if (!fs) {
        setScriptError("Could not read vstream, nrho and mixture fractions from this file.");
        return;
      }
      applyScriptFreestream(fs, file.name);
    };
    reader.readAsText(file);
  };

  const handleLoadSample = (sampleDim?: Dimension) => {
    const useDim = sampleDim ?? inputs.dim;
    const useAxisym = useDim === 2 && inputs.isAxisym;
    const sampleText = generateSampleSurfDump({
      dim: useDim,
      isAxisym: useAxisym,
      rhoKgM3: inputs.rhoKgM3,
      velocityMs: inputs.velocityMs,
      radiusM: Math.max(inputs.refLength / 2, 0.1),
    });
    const name =
      useDim === 3
        ? "sample_3d_sphere_surf.2000.dat"
        : useAxisym
          ? "sample_axisym_surf.2000.dat"
          : "sample_cyl_surf.2000.dat";
    loadDumpText(sampleText, name, useAxisym);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const activeSnapshot = dump?.timesteps[snapshotIdx] ?? null;

  const summary = useMemo<AeroSummary | null>(() => {
    if (!activeSnapshot) return null;
    return computeAeroSummary(activeSnapshot, mapping, inputs);
  }, [activeSnapshot, mapping, inputs]);

  const chartData = useMemo(() => {
    if (!summary) return [];
    const sorted = [...summary.elements].sort((a, b) =>
      xAxisMode === "x" ? a.cx - b.cx : a.thetaDeg - b.thetaDeg
    );
    // Downsample gently if massive 3D mesh (>600 points) to keep Recharts smooth
    const stride = sorted.length > 600 ? Math.ceil(sorted.length / 600) : 1;
    const out = [];
    for (let i = 0; i < sorted.length; i += stride) {
      const e = sorted[i];
      out.push({
        x: Number((xAxisMode === "x" ? e.cx : e.thetaDeg).toFixed(4)),
        cp: e.cp !== null ? Number(e.cp.toFixed(4)) : null,
        pressPa: e.press !== null ? Number(e.press.toPrecision(4)) : null,
        heatKwM2: e.heatFlux !== null ? Number((e.heatFlux / 1000).toPrecision(4)) : null,
      });
    }
    return out;
  }, [summary, xAxisMode]);

  const handleExportCsv = () => {
    if (!summary || !dump) return;
    const csv = exportSurfMetricsCsv(summary);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${dump.filename.replace(/\.[^.]+$/, "")}_aero.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const colOptions = activeSnapshot?.columns ?? [];

  const renderColSelect = (
    label: string,
    key: keyof SurfColumnMapping
  ) => (
    <label key={key} className="flex items-center justify-between gap-2 text-[11px]">
      <span className="text-slate-600">{label}</span>
      <select
        value={mapping[key] === null ? "" : String(mapping[key])}
        onChange={(e) => {
          const val = e.target.value === "" ? null : Number(e.target.value);
          setMapping((prev) => ({ ...prev, [key]: val }));
        }}
        className="w-32 border border-slate-200 rounded px-1.5 py-0.5 bg-white text-[11px]"
      >
        <option value="">-- None --</option>
        {colOptions.map((c, idx) => (
          <option key={`${c}_${idx}`} value={idx}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );

  const bodyOverlayPoints = useMemo(() => {
    if (!summary) return undefined;
    return summary.elements.map((e) => ({ x: e.cx, y: e.cy, z: e.cz, size: Math.sqrt(e.area) }));
  }, [summary]);

  return (
    <div
      className="h-full w-full flex overflow-hidden bg-slate-100/70 relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDraggingFile) setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setIsDraggingFile(false);
      }}
      onDrop={handleDropFile}
    >
      {isDraggingFile && (
        <div className="absolute inset-0 z-30 bg-blue-600/15 backdrop-blur-[1px] border-2 border-dashed border-blue-500 flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-xl bg-white shadow-lg border border-blue-200 text-sm font-semibold text-blue-700">
            Drop flow.*.dat, surf.*.dat, or in.sparta here
          </div>
        </div>
      )}
      {/* Left Settings Sidebar */}
      <aside className="w-[330px] xl:w-[360px] shrink-0 border-r border-slate-200 bg-slate-100/70 h-full overflow-y-auto p-3 space-y-2.5 text-xs">
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1">
          1. Flowfield &amp; Surface Inputs
        </div>
        {/* Flowfield (flow.*.dat) Input */}
        <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Flowfield (flow.*.dat)</span>
            <span className="text-[10px] text-slate-500">P, T, n, |V|, M</span>
          </div>
          <input
            ref={flowInputRef}
            type="file"
            accept=".dat,.txt"
            onChange={handleFlowFileChange}
            className="block w-full text-xs"
          />
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={handleLoadSampleFlow}
              className="flex-1 py-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium text-[11px]"
            >
              Sample Flow (Bow Shock)
            </button>
            {flowDump && (
              <button
                type="button"
                onClick={() => {
                  setFlowDump(null);
                  setFlowError(null);
                  if (flowInputRef.current) flowInputRef.current.value = "";
                  if (summary) setViewMode("surface");
                }}
                className="px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 font-medium text-[11px]"
              >
                Clear
              </button>
            )}
          </div>
          {flowError && <p className="text-[11px] text-red-600 font-medium">{flowError}</p>}
        </div>

        {/* in.sparta Freestream Input (independent of Tab 1) */}
        <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800">Run Script (in.sparta)</span>
            {loadedScript ? (
              <button
                type="button"
                onClick={() => {
                  setLoadedScript(null);
                  setScriptError(null);
                  if (scriptInputRef.current) scriptInputRef.current.value = "";
                }}
                className="text-[10px] font-medium text-slate-500 hover:text-slate-800 underline"
              >
                Clear
              </button>
            ) : (
              <span className="text-[10px] text-slate-500">ρ∞, V∞, AoA, M_mol</span>
            )}
          </div>
          <input
            ref={scriptInputRef}
            type="file"
            accept=".sparta,.in,.txt"
            onChange={handleScriptChange}
            className="block w-full text-xs"
          />
          {scriptError ? (
            <p className="text-[11px] text-red-600 font-medium">{scriptError}</p>
          ) : loadedScript ? (
            <p className="text-[11px] text-emerald-700 font-medium">
              Loaded {loadedScript.filename} (M_mol {loadedScript.fs.meanMolarMassGmol} g/mol)
            </p>
          ) : (
            <p className="text-[11px] text-amber-700 leading-snug">
              Optional: load the run&apos;s <code>in.sparta</code> to auto-set freestream &amp; Mach gas mass, or edit values below.
            </p>
          )}
        </div>

        {/* Surface (surf.*.dat) Input */}
        <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Surface (surf.*.dat)</span>
            <span className="text-[10px] text-slate-500">C_D, C_L, Moments</span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".dat,.txt,.surf,.csv"
            onChange={handleFileChange}
            className="block w-full text-xs"
          />
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => handleLoadSample(2)}
              className="flex-1 py-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium text-[11px]"
            >
              2D Sample
            </button>
            <button
              type="button"
              onClick={() => handleLoadSample(3)}
              className="flex-1 py-1.5 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium text-[11px]"
            >
              3D Sample
            </button>
            {summary && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium text-[11px]"
              >
                CSV
              </button>
            )}
          </div>

          {dump && dump.timesteps.length > 1 && (
            <label className="block pt-1">
              <span className="text-slate-600">Timestep Snapshot</span>
              <select
                value={snapshotIdx}
                onChange={(e) => setSnapshotIdx(Number(e.target.value))}
                className="w-full border border-slate-200 rounded p-1 bg-white mt-0.5 tabular-nums"
              >
                {dump.timesteps.map((t, idx) => (
                  <option key={idx} value={idx}>
                    Step {t.timestep.toLocaleString()} ({t.rows.length} elements)
                  </option>
                ))}
              </select>
            </label>
          )}

          {parseError && <p className="text-[11px] text-red-600 font-medium">{parseError}</p>}
        </div>

        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
          2. Freestream &amp; Reference
        </div>
        <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-2 tabular-nums">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-800">Normalization Inputs</span>
            <span className="text-[10px] text-slate-500 font-mono">
              {loadedScript ? "from in.sparta" : "manual"}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { label: "2D Planar", dim: 2 as Dimension, axisym: false },
                { label: "2D Axisym", dim: 2 as Dimension, axisym: true },
                { label: "3D", dim: 3 as Dimension, axisym: false },
              ] as const
            ).map((opt) => {
              const active = inputs.dim === opt.dim && inputs.isAxisym === opt.axisym;
              return (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() =>
                    setInputs((prev) => ({
                      ...prev,
                      dim: opt.dim,
                      isAxisym: opt.axisym,
                      symmetryFactor: opt.axisym ? 1 : prev.symmetryFactor,
                    }))
                  }
                  className={`py-1 rounded border text-[11px] font-medium ${
                    active
                      ? "bg-slate-800 text-white border-slate-800"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="text-slate-600">Density ρ∞ (kg/m³)</span>
              <input
                type="number"
                step="any"
                value={inputs.rhoKgM3}
                onChange={(e) =>
                  setInputs((prev) => ({ ...prev, rhoKgM3: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
              />
            </label>
            <label>
              <span className="text-slate-600">Velocity V∞ (m/s)</span>
              <input
                type="number"
                step={50}
                value={inputs.velocityMs}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    velocityMs: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
              />
            </label>
          </div>

          <div className="p-2 rounded bg-slate-50 border border-slate-200/80 flex items-center justify-between text-[11px]">
            <span className="text-slate-600">Dynamic Pressure q∞</span>
            <span className="font-mono font-semibold text-slate-900">
              {fmtSci(0.5 * inputs.rhoKgM3 * inputs.velocityMs * inputs.velocityMs, 3)} Pa
            </span>
          </div>

          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-600">Gas Molar Mass M_mol (g/mol, for Mach)</span>
            <input
              type="number"
              step={0.1}
              min={1}
              value={meanMolarMassGmol}
              onChange={(e) => setMeanMolarMassGmol(Math.max(1, Number(e.target.value) || 28.96))}
              className="w-20 border border-slate-200 rounded p-1 font-mono text-[11px] text-right"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="text-slate-600">
                Ref Area S_ref ({inputs.dim === 2 && !inputs.isAxisym ? "m²/m" : "m²"})
              </span>
              <input
                type="number"
                step="any"
                min={1e-9}
                value={inputs.refArea}
                onChange={(e) =>
                  setInputs((prev) => ({ ...prev, refArea: Math.max(1e-9, Number(e.target.value) || 1e-9) }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
              />
            </label>
            {inputs.dim === 3 && (
              <label>
                <span className="text-slate-600">Up axis</span>
                <select
                  value={inputs.aoaPlane ?? "xy"}
                  onChange={(e) =>
                    setInputs((prev) => ({ ...prev, aoaPlane: e.target.value as "xy" | "xz" }))
                  }
                  className="w-full border border-slate-200 p-1 rounded mt-0.5 bg-white"
                >
                  <option value="xy">+Y up</option>
                  <option value="xz">+Z up</option>
                </select>
              </label>
            )}
            <label>
              <span className="text-slate-600">Angle of Attack (°)</span>
              <input
                type="number"
                step={1}
                value={inputs.aoaDeg}
                onChange={(e) =>
                  setInputs((prev) => ({ ...prev, aoaDeg: Number(e.target.value) || 0 }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
              />
            </label>
          </div>

          {summary && (
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                onClick={() =>
                  setInputs((prev) => ({
                    ...prev,
                    refArea: Number(summary.autoRefAreaFrontal.toPrecision(5)),
                  }))
                }
                className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] text-slate-700"
              >
                Frontal ({fmtSci(summary.autoRefAreaFrontal, 3)})
              </button>
              <button
                type="button"
                onClick={() =>
                  setInputs((prev) => ({
                    ...prev,
                    refArea: Number(summary.autoRefAreaAxisym.toPrecision(5)),
                  }))
                }
                className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] text-slate-700"
              >
                πR² ({fmtSci(summary.autoRefAreaAxisym, 3)})
              </button>
              <button
                type="button"
                onClick={() =>
                  setInputs((prev) => ({
                    ...prev,
                    refArea: Number(summary.autoRefAreaChord.toPrecision(5)),
                  }))
                }
                className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[10px] text-slate-700"
              >
                Chord ({fmtSci(summary.autoRefAreaChord, 3)})
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="text-slate-600">Ref Length L_ref (m)</span>
              <input
                type="number"
                step="any"
                min={1e-9}
                value={inputs.refLength}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    refLength: Math.max(1e-9, Number(e.target.value) || 1e-9),
                  }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
              />
            </label>
            {inputs.dim === 3 ? (
              <label>
                <span className="text-slate-600">Ref Span b_ref (m)</span>
                <input
                  type="number"
                  step="any"
                  min={1e-9}
                  value={inputs.refSpan}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      refSpan: Math.max(1e-9, Number(e.target.value) || 1e-9),
                    }))
                  }
                  className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
                />
              </label>
            ) : (
              <label>
                <span className="text-slate-600">Symmetry Factor</span>
                <select
                  value={inputs.symmetryFactor}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      symmetryFactor: Number(e.target.value) as 1 | 2,
                    }))
                  }
                  className="w-full border border-slate-200 rounded p-1 mt-0.5 bg-white text-[11px]"
                >
                  <option value={1}>1× (Full / Axisym)</option>
                  <option value={2}>2× (Half-Symmetry)</option>
                </select>
              </label>
            )}
          </div>

          {inputs.dim === 3 && (
            <label className="block">
              <span className="text-slate-600">Symmetry Factor</span>
              <select
                value={inputs.symmetryFactor}
                onChange={(e) =>
                  setInputs((prev) => ({
                    ...prev,
                    symmetryFactor: Number(e.target.value) as 1 | 2,
                  }))
                }
                className="w-full border border-slate-200 rounded p-1 mt-0.5 bg-white text-[11px]"
              >
                <option value={1}>1× (Full)</option>
                <option value={2}>2× (Half-Symmetry)</option>
              </select>
            </label>
          )}

          {/* Moment Reference Center (CG) */}
          <div className="pt-1.5 border-t border-slate-100 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 font-medium">Moment Reference / CG (m)</span>
              <div className="flex gap-1.5">
                {summary && (
                  <button
                    type="button"
                    onClick={() =>
                      setInputs((prev) => ({
                        ...prev,
                        momentOrigin: [
                          Number(summary.centroid[0].toFixed(4)),
                          Number(summary.centroid[1].toFixed(4)),
                          Number(summary.centroid[2].toFixed(4)),
                        ],
                      }))
                    }
                    className="text-[10px] font-semibold text-blue-600 hover:underline"
                  >
                    Centroid
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInputs((prev) => ({ ...prev, momentOrigin: [0, 0, 0] }))}
                  className="text-[10px] font-medium text-slate-500 hover:underline"
                >
                  Origin
                </button>
              </div>
            </div>
            <div className={`grid ${inputs.dim === 3 ? "grid-cols-3" : "grid-cols-2"} gap-1.5`}>
              {(inputs.dim === 3 ? ([0, 1, 2] as const) : ([0, 1] as const)).map((axisIdx) => (
                <label key={axisIdx}>
                  <span className="text-[10px] text-slate-500">
                    {axisIdx === 0 ? "x₀" : axisIdx === 1 ? "y₀" : "z₀"}
                  </span>
                  <input
                    type="number"
                    step={0.05}
                    value={inputs.momentOrigin[axisIdx]}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 0;
                      setInputs((prev) => {
                        const nextOrigin: [number, number, number] = [...prev.momentOrigin];
                        nextOrigin[axisIdx] = val;
                        return { ...prev, momentOrigin: nextOrigin };
                      });
                    }}
                    className="w-full border border-slate-200 rounded p-1 mt-0.5 font-mono text-[11px]"
                  />
                </label>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-1.5 pt-0.5 cursor-pointer text-[11px] text-slate-700">
            <input
              type="checkbox"
              checked={inputs.forceIsPerArea}
              onChange={(e) =>
                setInputs((prev) => ({ ...prev, forceIsPerArea: e.target.checked }))
              }
            />
            <span>Multiply force columns by area (use for px/py stress)</span>
          </label>
        </div>

        {activeSnapshot && (
          <>
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
              3. Column Mapping
            </div>
            <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm space-y-1.5">
              <div className="font-semibold text-slate-800 pb-1 border-b border-slate-100">
                Detected Columns ({colOptions.length})
              </div>
              {renderColSelect("Force X (fx)", "fxCol")}
              {renderColSelect("Force Y (fy)", "fyCol")}
              {inputs.dim === 3 && renderColSelect("Force Z (fz)", "fzCol")}
              {renderColSelect("Pressure (press)", "pressCol")}
              {renderColSelect("Heat Flux (etot)", "heatCol")}
              {renderColSelect("Impact Count (n)", "countCol")}
            </div>
          </>
        )}
      </aside>

      {/* Main Results Workspace */}
      <section className="flex-1 min-w-0 h-full overflow-y-auto p-4 space-y-4">
        {/* Sub-view Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
          <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("flow")}
              className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1.5 ${
                viewMode === "flow"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <span>Flowfield Contour</span>
              {flowDump && (
                <span className="px-1.5 py-0.2 rounded-full bg-blue-100 text-blue-700 text-[10px] font-mono">
                  {flowDump.timesteps[flowDump.timesteps.length - 1]?.numCells.toLocaleString()}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("surface")}
              className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1.5 ${
                viewMode === "surface"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <span>Surface &amp; Aero</span>
              {summary && (
                <span className="px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-mono">
                  C_D {summary.cd.toFixed(2)}
                </span>
              )}
            </button>
          </div>
          <span className="text-[11px] text-slate-500">
            Drag &amp; drop <code>flow.*.dat</code>, <code>surf.*.dat</code>, or <code>in.sparta</code> anywhere
          </span>
        </div>

        {viewMode === "flow" ? (
          flowDump ? (
            <FlowFieldViewer
              flow={flowDump}
              defaultPlane={inputs.dim === 3 && inputs.aoaPlane === "xz" ? "xz" : "xy"}
              bodyPoints={bodyOverlayPoints}
              meanMolarMassGmol={meanMolarMassGmol}
              isAxisymHint={inputs.isAxisym}
            />
          ) : (
            <div className="h-[calc(100%-56px)] flex items-center justify-center">
              <div className="max-w-md text-center space-y-3 p-6 bg-white border border-slate-200 rounded-xl shadow-sm">
                <div className="text-base font-bold text-slate-900">
                  Macroscopic Flowfield Contour Viewer
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Upload or drop a SPARTA <code>flow.*.dat</code> grid dump to visualize{" "}
                  <b>Pressure (P)</b>, <b>Temperature (T)</b>, <b>Number Density (n)</b>,{" "}
                  <b>Velocity |V|</b>, <b>Mach (M)</b>, and <b>PPC</b> — including multi-level AMR grids,
                  velocity vectors, axisymmetric mirroring, and 3D cross-section slices.
                </p>
                <div className="flex justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => flowInputRef.current?.click()}
                    className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                  >
                    Upload flow.*.dat
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadSampleFlow}
                    className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                  >
                    Sample Bow Shock
                  </button>
                </div>
              </div>
            </div>
          )
        ) : !summary ? (
          <div className="h-[calc(100%-56px)] flex items-center justify-center">
            <div className="max-w-md text-center p-6 bg-white border border-slate-200 rounded-xl shadow-sm space-y-3">
              <div className="text-base font-bold text-slate-900">
                Aerodynamic &amp; Surface Heat-Flux Analysis
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Upload a SPARTA <code>surf.*.dat</code> dump file generated by{" "}
                <code>dump dsurf</code> to automatically integrate{" "}
                <b>C_D, C_L, C_m, L/D</b>, pressure coefficient <b>C_p</b>, and surface heat
                flux <b>q_w</b> right in your browser.
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                >
                  Upload surf.*.dat
                </button>
                <button
                  type="button"
                  onClick={() => handleLoadSample(2)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                >
                  2D Sample
                </button>
                <button
                  type="button"
                  onClick={() => handleLoadSample(3)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                >
                  3D Sample
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Top Summary Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {dump?.filename}{" "}
                  <span className="font-normal text-slate-500">
                    · Step {activeSnapshot?.timestep.toLocaleString()} ·{" "}
                    {summary.elementCount.toLocaleString()} elements
                  </span>
                </h2>
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                Wetted Area: <b>{fmtSci(summary.totalWettedArea, 3)} m²</b>
                {summary.totalHits !== null && (
                  <>
                    {" "}
                    · Total Impacts: <b>{Math.round(summary.totalHits).toLocaleString()}</b>
                  </>
                )}
              </div>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                <div className="text-[11px] font-medium text-slate-500">Drag Coefficient (C_D)</div>
                <div className="text-xl font-bold font-mono text-slate-900 mt-0.5">
                  {summary.cd.toFixed(4)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  F_D = {fmtSci(summary.dragN, 3)} N
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                <div className="text-[11px] font-medium text-slate-500">Lift Coefficient (C_L)</div>
                <div className="text-xl font-bold font-mono text-slate-900 mt-0.5">
                  {summary.cl.toFixed(4)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  F_L = {fmtSci(summary.liftN, 3)} N
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                <div className="text-[11px] font-medium text-slate-500">L / D Ratio</div>
                <div className="text-xl font-bold font-mono text-slate-900 mt-0.5">
                  {summary.lOverD !== null ? summary.lOverD.toFixed(3) : "--"}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  C_m = {summary.cm.toFixed(4)}
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                <div className="text-[11px] font-medium text-slate-500">Peak Pressure (P_max)</div>
                <div className="text-lg font-bold font-mono text-blue-700 mt-0.5">
                  {summary.peakPressPa !== null ? `${fmtSci(summary.peakPressPa, 3)} Pa` : "--"}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Peak C_p = {summary.peakCp !== null ? summary.peakCp.toFixed(3) : "--"}
                </div>
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                <div className="text-[11px] font-medium text-slate-500">Peak Heat Flux (q_max)</div>
                <div className="text-lg font-bold font-mono text-red-600 mt-0.5">
                  {fmtHeat(summary.peakHeatWm2)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Total Q = {summary.totalHeatW !== null ? `${fmtSci(summary.totalHeatW, 3)} W` : "--"}
                </div>
              </div>
            </div>

            {/* Charts Grid */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              {/* Surface Distribution Line Chart */}
              <div className="xl:col-span-7 p-4 bg-white border border-slate-200 rounded-lg shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800">
                    Surface Distribution ({plotMetric === "cp" ? "Pressure Coefficient C_p" : "Heat Flux (kW/m²)"})
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <div className="inline-flex rounded border border-slate-200 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setPlotMetric("cp")}
                        className={`px-2 py-0.5 font-medium ${
                          plotMetric === "cp"
                            ? "bg-blue-600 text-white"
                            : "bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        C_p
                      </button>
                      <button
                        type="button"
                        onClick={() => setPlotMetric("heat")}
                        className={`px-2 py-0.5 font-medium ${
                          plotMetric === "heat"
                            ? "bg-red-600 text-white"
                            : "bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        Heat Flux
                      </button>
                    </div>
                    <div className="inline-flex rounded border border-slate-200 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setXAxisMode("x")}
                        className={`px-2 py-0.5 font-medium ${
                          xAxisMode === "x"
                            ? "bg-slate-800 text-white"
                            : "bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        vs X (m)
                      </button>
                      <button
                        type="button"
                        onClick={() => setXAxisMode("theta")}
                        className={`px-2 py-0.5 font-medium ${
                          xAxisMode === "theta"
                            ? "bg-slate-800 text-white"
                            : "bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        vs θ (°)
                      </button>
                    </div>
                  </div>
                </div>

                <div className="h-[260px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis
                        dataKey="x"
                        tick={{ fontSize: 11 }}
                        label={{
                          value: xAxisMode === "x" ? "Axial Position x (m)" : "Angle from Stagnation θ (°)",
                          position: "insideBottom",
                          offset: -4,
                          fontSize: 11,
                        }}
                      />
                      <YAxis tick={{ fontSize: 11 }} width={64} />
                      <Tooltip />
                      <Line
                        type="monotone"
                        dataKey={plotMetric === "cp" ? "cp" : "heatKwM2"}
                        name={plotMetric === "cp" ? "Cp" : "Heat Flux (kW/m²)"}
                        stroke={plotMetric === "cp" ? "#2563eb" : "#dc2626"}
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* 2D Body Colored Map */}
              <div className="xl:col-span-5 p-4 bg-white border border-slate-200 rounded-lg shadow-sm space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">
                    Surface Map ({plotMetric === "cp" ? "C_p" : "Heat Flux"})
                  </span>
                  <span className="text-[10px] text-slate-500">Hover points for values</span>
                </div>
                <SurfaceColorPlot
                  summary={summary}
                  metric={plotMetric}
                  zUp={inputs.dim === 3 && inputs.aoaPlane === "xz"}
                  aoaDeg={inputs.isAxisym ? 0 : inputs.aoaDeg}
                />
              </div>
            </div>

            {/* 6-DOF Forces & Moments Breakdown */}
            {(() => {
              const zUp = inputs.dim === 3 && inputs.aoaPlane === "xz";
              const pitchAxis = zUp ? "Y" : "Z";
              const pitchSym = zUp ? "M_y" : "M_z";
              const pitchCoeff = zUp ? "C_m" : "C_Mz";
              const yawAxis = zUp ? "Z" : "Y";
              const yawSym = zUp ? "M_z" : "M_y";
              const yawCoeff = zUp ? "C_n" : "C_My";
              return (
                <div className="p-4 bg-white border border-slate-200 rounded-lg shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-800">
                      6-DOF Forces &amp; Moments{" "}
                      <span className="font-normal text-slate-500">
                        (about CG [{inputs.momentOrigin.map((v) => v.toFixed(3)).join(", ")}] m)
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-500 font-mono">
                      {zUp
                        ? "Frame: +X flow · +Z up · +Y span (Roll=Mx, Pitch=-My, Yaw=Mz)"
                        : "Frame: +X flow · +Y up · +Z span (Roll=Mx, Yaw=My, Pitch=Mz)"}
                    </span>
                  </div>

                  {/* Roll / Pitch / Yaw Moment Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
                    <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200/80">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-slate-600">Roll Moment (M_x)</span>
                        <span className="text-[10px] font-mono text-slate-500">about X</span>
                      </div>
                      <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
                        C_Mx = {summary.cmRoll.toFixed(4)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        M_x = {fmtSci(summary.rollMomentNm, 4)} N·m
                      </div>
                    </div>

                    <div className="p-2.5 rounded-md bg-blue-50/50 border border-blue-200/80">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-blue-900">
                          Pitch Moment ({pitchSym})
                        </span>
                        <span className="text-[10px] font-mono text-blue-700">about {pitchAxis}</span>
                      </div>
                      <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
                        {pitchCoeff} = {summary.cmPitch.toFixed(4)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-600">
                        Pitch = {fmtSci(summary.pitchMomentNm, 4)} N·m
                      </div>
                    </div>

                    <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200/80">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-slate-600">
                          Yaw Moment ({yawSym})
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">about {yawAxis}</span>
                      </div>
                      <div className="text-base font-bold font-mono text-slate-900 mt-0.5">
                        {yawCoeff} = {summary.cmYaw.toFixed(4)}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        Yaw = {fmtSci(summary.yawMomentNm, 4)} N·m
                      </div>
                    </div>
                  </div>

                  {/* Raw Force Components & Stanton */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                    <div className="p-2 rounded bg-slate-50 border border-slate-200/80">
                      <div className="text-[10px] font-sans text-slate-500">Total F_x</div>
                      <div className="font-semibold text-slate-900">{fmtSci(summary.fxTotal, 4)} N</div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200/80">
                      <div className="text-[10px] font-sans text-slate-500">
                        {zUp ? `Side Force F_y (C_Y = ${summary.cy.toFixed(4)})` : "Total F_y"}
                      </div>
                      <div className="font-semibold text-slate-900">{fmtSci(summary.fyTotal, 4)} N</div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200/80">
                      <div className="text-[10px] font-sans text-slate-500">
                        {zUp ? "Total F_z (Up)" : `Side Force F_z (C_Y = ${summary.cy.toFixed(4)})`}
                      </div>
                      <div className="font-semibold text-slate-900">{fmtSci(summary.fzTotal, 4)} N</div>
                    </div>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200/80">
                      <div className="text-[10px] font-sans text-slate-500">Peak Stanton (St)</div>
                      <div className="font-semibold text-slate-900">{fmtSci(summary.peakStanton, 3)}</div>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 pt-0.5">
                    Tip: Moments are integrated as <code>Σ (r − r_CG) × F</code>. In 2D, Roll and Yaw are 0 and Pitch (M_z) is active. Adjust CG (x₀, y₀, z₀) on the left to evaluate pitching/directional stability.
                  </p>
                </div>
              );
            })()}
          </>
        )}
      </section>
    </div>
  );
}
