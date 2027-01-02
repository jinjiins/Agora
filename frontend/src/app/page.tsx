"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import dynamic from "next/dynamic";
import GridCanvas, { CanvasToolMode } from "@/components/GridCanvas";
import BoxInspectorBar from "@/components/BoxInspectorBar";
import DefaultGeometryPanel from "@/components/DefaultGeometryPanel";
import AtmospherePanel, { AtmosphereOptions } from "@/components/AtmospherePanel";
import WallConditionPanel from "@/components/WallConditionPanel";
import BoundaryBoxPanel from "@/components/BoundaryBoxPanel";
import SimControlPanel from "@/components/SimControlPanel";
import HpcEstimatorPanel from "@/components/HpcEstimatorPanel";
import SpartaScriptViewer from "@/components/SpartaScriptViewer";
import ResultsAeroPanel from "@/components/ResultsAeroPanel";
import LogDashboard from "@/components/LogDashboard";
import {
  DEFAULT_GEOMETRIES,
  DefaultGeometryId,
  DefaultGeometryPreset,
  generateDefaultSurf,
} from "@/lib/defaultGeometries";
import { RecommendedGrid, computeRecommendedGrid } from "@/lib/gridModel";
import { ConfigFeedbackPatch, DiagnosticConfigContext } from "@/lib/postRunFeedback";
import {
  parseSpartaSurf,
  validateSurf,
  computeGridMetrics,
  computeTransformedBounds,
  computeAutoDomainBox,
  estimateFallbackAtmosphere,
  estimateStepRecommendation,
  generateSpartaScript,
  flowDirection,
  inflowFaces,
  DEFAULT_SIM_CONFIG,
  SurfData,
  BoxRegion,
  AtmoResult,
  FnumMode,
  SurfTransform,
  BoxBoundary,
  WallCondition,
  Dimension,
  SimConfig,
  EmitFace,
} from "@/lib/surfParser";

const GridCanvas3D = dynamic(() => import("@/components/GridCanvas3D"), { ssr: false });

function constrainBox(box: BoxRegion, axisym: boolean, dim: Dimension): BoxRegion {
  const eps = 1e-4;
  const xmin = box.xmin;
  const xmax = box.xmax <= xmin + eps ? xmin + eps : box.xmax;

  let ymin = box.ymin;
  let ymax = box.ymax;
  if (axisym) {
    if (box.level === 1) {
      ymin = 0.0;
      ymax = box.ymax > eps ? box.ymax : Math.max(Math.abs(box.ymax - box.ymin), 0.1);
    } else {
      ymin = Math.max(0.0, box.ymin);
      ymax = Math.max(box.ymax, ymin + eps);
    }
  } else if (ymax <= ymin + eps) {
    ymax = ymin + eps;
  }

  const zmin = box.zmin;
  const zmax = dim === 3 && box.zmax <= zmin + eps ? zmin + eps : box.zmax;

  return { ...box, xmin, xmax, ymin, ymax, zmin, zmax };
}

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<"config" | "log" | "results">("config");
  const [showLeftPanel, setShowLeftPanel] = useState(true);
  const [showRightPanel, setShowRightPanel] = useState(true);
  const [toolMode, setToolMode] = useState<CanvasToolMode>("draw");
  const [showGridLines, setShowGridLines] = useState(true);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [copied, setCopied] = useState(false);

  const [surfFilename, setSurfFilename] = useState("geometry.surf");
  const [surfData, setSurfData] = useState<SurfData | null>(null);
  const [domainBox, setDomainBox] = useState<BoxRegion | null>(null);
  const [refineRegions, setRefineRegions] = useState<BoxRegion[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activePresetId, setActivePresetId] = useState<DefaultGeometryId | null>(null);
  const [presetSizeM, setPresetSizeM] = useState<number>(1.0);
  const [convertedSurfText, setConvertedSurfText] = useState<string | null>(null);

  const [showNormals, setShowNormals] = useState(true);
  const [transform, setTransform] = useState<SurfTransform>({
    invert: false,
    rotateDeg: 0,
    scale: 1.0,
  });

  const [boundary, setBoundary] = useState<BoxBoundary>({
    xlo: "o",
    xhi: "o",
    ylo: "o",
    yhi: "o",
    zlo: "o",
    zhi: "o",
  });

  const [wall, setWall] = useState<WallCondition>({
    model: "diffuse",
    tempK: 300,
    acc: 1.0,
    accN: 0.9,
    accT: 0.9,
    accRot: 0.9,
  });

  const [velocityMs, setVelocityMs] = useState(7500);
  const [aoaDeg, setAoaDeg] = useState(0);
  const [aoaPlane, setAoaPlane] = useState<"xy" | "xz">("xy");
  const [nx, setNx] = useState(50);
  const [ny, setNy] = useState(50);
  const [nz, setNz] = useState(50);

  const [fnumMode, setFnumMode] = useState<FnumMode>("weight_volume");
  const [targetPpc, setTargetPpc] = useState(10);
  const autoPpcRef = useRef(10);
  const [targetErrorPct, setTargetErrorPct] = useState(3);
  const [gridRec, setGridRec] = useState<RecommendedGrid | null>(null);
  const [gridRecStale, setGridRecStale] = useState(false);
  const [maxParticles, setMaxParticles] = useState(2_000_000);
  const [backendAtmo, setBackendAtmo] = useState<AtmoResult | null>(null);
  const [atmoSource, setAtmoSource] = useState<"backend" | "fallback">("fallback");
  const [sim, setSim] = useState<SimConfig>(DEFAULT_SIM_CONFIG);

  const [atmoOptions, setAtmoOptions] = useState<AtmosphereOptions>({
    model: "nrlmsis21",
    altitudeKm: 100,
    lat: 0,
    lon: 0,
    dateIso: "2026-01-01T12:00",
    f107: 140,
    f107a: 140,
    ap: 15,
    selectedSpecies: ["N2", "O2", "O", "He", "Ar"],
    minMoleFraction: 1e-4,
  });

  const dim = surfData?.dim ?? 2;
  const isAxisym = dim === 2 && boundary.ylo === "a";
  const showSymmetryAxis = dim === 2 && (boundary.ylo === "a" || boundary.ylo === "r");

  const validation = useMemo(
    () => (surfData ? validateSurf(surfData, 1e-7, isAxisym) : null),
    [surfData, isAxisym]
  );

  const metrics = useMemo(
    () => computeGridMetrics(dim, domainBox, refineRegions, nx, ny, nz, isAxisym),
    [dim, domainBox, refineRegions, nx, ny, nz, isAxisym]
  );

  const fallbackAtmo = useMemo(
    () =>
      estimateFallbackAtmosphere({
        dim,
        altitudeKm: atmoOptions.altitudeKm,
        velocityMs,
        selectedSpecies: atmoOptions.selectedSpecies,
        minMoleFraction: atmoOptions.minMoleFraction,
        domainVolume: metrics.domainVolume,
        lv1CellVol: metrics.lv1CellVol,
        finestDx: metrics.finestDx,
        finestDy: metrics.finestDy,
        finestDz: metrics.finestDz,
        estTotalCells: metrics.estTotalCells,
        targetPpc,
        fnumMode,
        maxParticles,
        isAxisym,
      }),
    [
      dim,
      atmoOptions.altitudeKm,
      velocityMs,
      atmoOptions.selectedSpecies,
      atmoOptions.minMoleFraction,
      metrics,
      targetPpc,
      fnumMode,
      maxParticles,
      isAxisym,
    ]
  );

  const effectiveAtmo = backendAtmo ?? fallbackAtmo;

  const mfpRequirement = useMemo(() => {
    const recDx = Math.max(effectiveAtmo.rec_dx_m, 1e-12);
    const ppc = Math.max(targetPpc, 1);

    let reqNx = 0;
    let reqNy = 0;
    let reqNz = 1;
    let reqCells = 0;

    if (domainBox) {
      const lx = Math.max(domainBox.xmax - domainBox.xmin, 1e-9);
      const ly = Math.max(domainBox.ymax - (isAxisym ? 0.0 : domainBox.ymin), 1e-9);
      const lz = dim === 3 ? Math.max(domainBox.zmax - domainBox.zmin, 1e-9) : 1.0;
      reqNx = Math.max(1, Math.ceil(lx / recDx));
      reqNy = Math.max(1, Math.ceil(ly / recDx));
      reqNz = dim === 3 ? Math.max(1, Math.ceil(lz / recDx)) : 1;
      reqCells = reqNx * reqNy * reqNz;
    } else {
      reqCells = Math.max(1, Math.ceil(metrics.domainVolume / Math.pow(recDx, dim)));
    }

    const reqParticles = reqCells * ppc;
    const reqRamMb = (reqParticles * 120.0) / (1024.0 * 1024.0);
    return { reqNx, reqNy, reqNz, reqCells, reqParticles, reqRamMb };
  }, [effectiveAtmo.rec_dx_m, targetPpc, domainBox, isAxisym, dim, metrics.domainVolume]);

  const stepRec = useMemo(
    () =>
      estimateStepRecommendation({
        dim,
        metrics,
        atmo: effectiveAtmo,
        velocityMs,
        collideModel: sim.collideModel,
        createInitialParticles: sim.createInitialParticles,
        wallTempK: wall.tempK,
        currentSim: {
          transientSteps: sim.transientSteps,
          sampleSteps: sim.sampleSteps,
          sampleEvery: sim.sampleEvery,
          statsInterval: sim.statsInterval,
        },
      }),
    [
      dim,
      metrics,
      effectiveAtmo,
      velocityMs,
      sim.collideModel,
      sim.createInitialParticles,
      wall.tempK,
      sim.transientSteps,
      sim.sampleSteps,
      sim.sampleEvery,
      sim.statsInterval,
    ]
  );

  const effectiveSim = useMemo<SimConfig>(
    () =>
      sim.autoSteps
        ? {
            ...sim,
            transientSteps: stepRec.recTransientSteps,
            sampleSteps: stepRec.recSampleSteps,
            sampleEvery: stepRec.recSampleEvery,
            statsInterval: stepRec.recStatsInterval,
          }
        : sim,
    [sim, stepRec]
  );

  const activeEmitFaces = useMemo(() => {
    const validFaces: EmitFace[] =
      dim === 3 ? ["xlo", "xhi", "ylo", "yhi", "zlo", "zhi"] : ["xlo", "xhi", "ylo", "yhi"];
    const dir = flowDirection(isAxisym ? 0 : aoaDeg, dim === 3 ? aoaPlane : "xy");
    const wanted = Array.from(new Set<EmitFace>([...sim.emitFaces, ...inflowFaces(dir)]));
    return wanted.filter((f) => validFaces.includes(f) && boundary[f] === "o");
  }, [dim, sim.emitFaces, boundary, isAxisym, aoaDeg, aoaPlane]);

  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || "";
        const res = await fetch(`${apiUrl}/api/atmosphere`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dim,
            altitude_km: atmoOptions.altitudeKm,
            velocity_ms: velocityMs,
            atmo_model: atmoOptions.model,
            lat: atmoOptions.lat,
            lon: atmoOptions.lon,
            date_iso: `${atmoOptions.dateIso}:00`,
            f107: atmoOptions.f107,
            f107a: atmoOptions.f107a,
            ap: atmoOptions.ap,
            selected_species: atmoOptions.selectedSpecies,
            min_mole_fraction: atmoOptions.minMoleFraction,
            domain_volume_m3: metrics.domainVolume,
            lv1_cell_vol_m3: metrics.lv1CellVol,
            finest_dx_m: metrics.finestDx,
            finest_dy_m: metrics.finestDy,
            finest_dz_m: metrics.finestDz,
            est_total_cells: metrics.estTotalCells,
            target_ppc: targetPpc,
            fnum_mode: fnumMode,
            max_particles: maxParticles,
            is_axisym: isAxisym,
          }),
        });
        if (res.ok) {
          setBackendAtmo(await res.json());
          setAtmoSource("backend");
        } else {
          setBackendAtmo(null);
          setAtmoSource("fallback");
        }
      } catch {
        setBackendAtmo(null);
        setAtmoSource("fallback");
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [dim, velocityMs, atmoOptions, metrics, targetPpc, fnumMode, maxParticles, isAxisym]);

  const handleBoundaryChange = (next: BoxBoundary) => {
    setBoundary(next);
    const nextIsAxisym = dim === 2 && next.ylo === "a";
    if (nextIsAxisym) {
      setSim((prev) => (prev.clipSurf ? prev : { ...prev, clipSurf: true }));
      setDomainBox((prev) => (prev ? constrainBox(prev, true, dim) : null));
      setRefineRegions((prev) =>
        prev.map((r) => {
          const h = Math.max(r.ymax - r.ymin, 1e-4);
          const ymin = Math.max(0.0, r.ymin);
          const ymax = Math.max(r.ymax, ymin + h);
          return constrainBox({ ...r, ymin, ymax }, true, dim);
        })
      );
    }
  };

  const loadPreset = (preset: DefaultGeometryPreset, sizeM: number) => {
    const surfText = generateDefaultSurf(preset.id, sizeM);
    const parsed = parseSpartaSurf(surfText);
    setActivePresetId(preset.id);
    setSurfFilename(preset.filename);
    setConvertedSurfText(surfText);
    setSurfData(parsed);
    setDomainBox(null);
    setRefineRegions([]);
    setSelectedLevel(null);
    setTransform({ invert: false, rotateDeg: 0, scale: 1.0 });
    if (parsed.dim === 3) {
      setBoundary((prev) => (prev.ylo === "a" ? { ...prev, ylo: "o" } : prev));
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handlePresetSizeChange = (nextSize: number) => {
    setPresetSizeM(nextSize);
    if (activePresetId && Number.isFinite(nextSize) && nextSize > 0) {
      const preset = DEFAULT_GEOMETRIES.find((p) => p.id === activePresetId);
      if (preset) {
        const surfText = generateDefaultSurf(preset.id, nextSize);
        const parsed = parseSpartaSurf(surfText);
        setConvertedSurfText(surfText);
        setSurfData(parsed);
        setDomainBox(null);
        setRefineRegions([]);
        setSelectedLevel(null);
      }
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setActivePresetId(null);
    setSurfFilename(file.name);
    setConvertedSurfText(null);
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseSpartaSurf(String(reader.result));
      setSurfData(parsed);
      setDomainBox(null);
      setRefineRegions([]);
      setSelectedLevel(null);
      if (parsed.dim === 3) {
        setBoundary((prev) => (prev.ylo === "a" ? { ...prev, ylo: "o" } : prev));
      }
    };
    reader.readAsText(file);
  };

  const handleDownloadText = (content: string, filename: string) => {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyScript = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(scriptText);
      } else {
        const ta = document.createElement("textarea");
        ta.value = scriptText;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = scriptText;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }
    }
  };

  const handleAddBox2D = useCallback(
    (box: {
      xmin: number; xmax: number; ymin: number; ymax: number; cx: number; cy: number;
    }) => {
      if (!domainBox) {
        const nextDomain = constrainBox(
          { level: 1, ...box, zmin: -0.5, zmax: 0.5, cz: 1 },
          isAxisym,
          2
        );
        setDomainBox(nextDomain);
        setSelectedLevel(1);
      } else {
        const nextLevel = refineRegions.length + 2;
        const nextRefine = constrainBox(
          { level: nextLevel, ...box, zmin: -0.5, zmax: 0.5, cz: 1 },
          isAxisym,
          2
        );
        setRefineRegions((prev) => [...prev, nextRefine]);
        setSelectedLevel(nextLevel);
      }
    },
    [domainBox, refineRegions.length, isAxisym]
  );

  const applyRecommendedGrid = (box: BoxRegion, targetPct: number) => {
    const grid = computeRecommendedGrid({
      dim,
      domainBox: box,
      surfData,
      transform,
      isAxisym,
      mfpM: effectiveAtmo.mfp_m,
      velocityMs,
      wallTempK: wall.tempK,
      diffuseWall: wall.model === "diffuse",
      meanMolarMass: effectiveAtmo.mean_molar_mass_g_mol,
      targetErrorPct: targetPct,
    });
    setNx(grid.nx);
    setNy(grid.ny);
    if (dim === 3) setNz(grid.nz);
    setRefineRegions(grid.refineRegions);
    // Follow the recommendation unless the user typed a higher PPC
    setTargetPpc(targetPpc === autoPpcRef.current ? grid.ppc : Math.max(targetPpc, grid.ppc));
    autoPpcRef.current = grid.ppc;
    setGridRec(grid);
    setGridRecStale(false);
  };

  useEffect(() => {
    setGridRecStale(true);
  }, [dim, isAxisym, velocityMs, atmoOptions.altitudeKm, atmoOptions.model, wall.tempK, wall.model, surfData, targetErrorPct, transform.scale, transform.rotateDeg]);

  useEffect(() => {
    if (!domainBox) setGridRec(null);
  }, [domainBox]);

  const handleAutoBox2D = () => {
    const raw = computeAutoDomainBox({
      dim: 2,
      surfData,
      transform,
      isAxisym,
      atmo: effectiveAtmo,
      velocityMs,
      collideModel: sim.collideModel,
    });
    const box = constrainBox(raw, isAxisym, 2);
    setDomainBox(box);
    applyRecommendedGrid(box, targetErrorPct);
    setSelectedLevel(1);
    setFitTrigger((t) => t + 1);
  };

  const handleCreate3DBox = (isDomain: boolean) => {
    if (!surfData) return;

    if (isDomain) {
      const newBox = computeAutoDomainBox({
        dim: 3,
        surfData,
        transform,
        isAxisym: false,
        atmo: effectiveAtmo,
        velocityMs,
        collideModel: sim.collideModel,
      });
      const box = constrainBox(newBox, false, 3);
      setDomainBox(box);
      applyRecommendedGrid(box, targetErrorPct);
      setSelectedLevel(1);
      return;
    }

    const b = computeTransformedBounds(surfData, transform, 3);
    const dx = Math.max(b.xmax - b.xmin, 0.1);
    const dy = Math.max(b.ymax - b.ymin, 0.1);
    const dz = Math.max(b.zmax - b.zmin, 0.1);
    const pad = 0.3;

    const newBox: BoxRegion = {
      level: refineRegions.length + 2,
      xmin: b.xmin - dx * pad,
      xmax: b.xmax + dx * pad,
      ymin: b.ymin - dy * pad,
      ymax: b.ymax + dy * pad,
      zmin: b.zmin - dz * pad,
      zmax: b.zmax + dz * pad,
      cx: 2,
      cy: 2,
      cz: 2,
    };
    setRefineRegions((prev) => [...prev, constrainBox(newBox, false, 3)]);
    setSelectedLevel(newBox.level);
  };

  const handleUpdateBox = useCallback(
    (lv: number, next: BoxRegion) => {
      const constrained = constrainBox(next, isAxisym, dim);
      if (lv === 1) setDomainBox(constrained);
      else setRefineRegions((prev) => prev.map((r) => (r.level === lv ? constrained : r)));
    },
    [isAxisym, dim]
  );

  const handleDeleteBox = useCallback((lv: number) => {
    if (lv === 1) {
      setDomainBox(null);
      setRefineRegions([]);
      setSelectedLevel(null);
    } else {
      setRefineRegions((prev) =>
        prev
          .filter((r) => r.level !== lv)
          .map((r, idx) => ({ ...r, level: idx + 2 }))
      );
      setSelectedLevel((prev) => (prev === lv ? null : prev));
    }
  }, []);

  const handleClearBoxes = () => {
    setDomainBox(null);
    setRefineRegions([]);
    setSelectedLevel(null);
  };

  const handleUndo = () => {
    if (refineRegions.length > 0) setRefineRegions((prev) => prev.slice(0, -1));
    else if (domainBox) setDomainBox(null);
    setSelectedLevel(null);
  };

  const currentDiagnosticConfig = useMemo<DiagnosticConfigContext>(
    () => ({
      source: "current",
      sourceLabel: "Current Tab 1 Config",
      dim,
      domainBox,
      refineRegions,
      nx,
      ny,
      nz,
      estTotalCells: metrics.estTotalCells,
      finestDx: metrics.finestDx,
      lv1Dx: metrics.lv1Dx,
      tempK: effectiveAtmo.temp_k,
      velocityMs,
      nrhoM3: effectiveAtmo.nrho_m3,
      fnum: effectiveAtmo.fnum,
      fnumMode,
      targetPpc,
      estParticles: effectiveAtmo.est_particles,
      dtS: effectiveAtmo.rec_dt_s,
      collideModel: sim.collideModel,
      transientSteps: effectiveSim.transientSteps,
      sampleSteps: effectiveSim.sampleSteps,
      sampleEvery: effectiveSim.sampleEvery,
      statsInterval: effectiveSim.statsInterval,
    }),
    [
      dim,
      domainBox,
      refineRegions,
      nx,
      ny,
      nz,
      metrics,
      effectiveAtmo,
      velocityMs,
      fnumMode,
      targetPpc,
      sim.collideModel,
      effectiveSim,
    ]
  );

  const handleApplyFeedback = useCallback(
    (patch: ConfigFeedbackPatch, switchToConfig = false) => {
      const hasStepPatch =
        patch.transientSteps !== undefined ||
        patch.sampleSteps !== undefined ||
        patch.sampleEvery !== undefined ||
        patch.statsInterval !== undefined;

      if (hasStepPatch) {
        setSim((prev) => ({
          ...prev,
          autoSteps: false,
          transientSteps: patch.transientSteps ?? effectiveSim.transientSteps,
          sampleSteps: patch.sampleSteps ?? effectiveSim.sampleSteps,
          sampleEvery: patch.sampleEvery ?? effectiveSim.sampleEvery,
          statsInterval: patch.statsInterval ?? effectiveSim.statsInterval,
        }));
      }
      if (patch.fnumMode !== undefined) {
        setFnumMode(patch.fnumMode);
      }
      if (patch.targetPpc !== undefined) {
        setTargetPpc(patch.targetPpc);
      }
      if (patch.addRefineRegion) {
        const reg = patch.addRefineRegion;
        setRefineRegions((prev) => {
          const nextLevel = prev.length + 2;
          const nextBox = constrainBox(
            {
              level: nextLevel,
              xmin: reg.xmin,
              xmax: reg.xmax,
              ymin: reg.ymin,
              ymax: reg.ymax,
              zmin: reg.zmin,
              zmax: reg.zmax,
              cx: reg.cx,
              cy: reg.cy,
              cz: dim === 3 ? reg.cz : 1,
            },
            isAxisym,
            dim
          );
          return [...prev, nextBox];
        });
      }
      if (switchToConfig) {
        setActiveTab("config");
      }
    },
    [effectiveSim, isAxisym, dim]
  );

  const scriptText = generateSpartaScript({
    dim,
    surfFilename,
    domainBox,
    refineRegions,
    nx,
    ny,
    nz,
    velocity: velocityMs,
    aoaDeg,
    aoaPlane,
    fnumMode,
    transform,
    boundary,
    wall,
    atmo: effectiveAtmo,
    sim: effectiveSim,
  });

  return (
    <main className="h-screen w-screen flex flex-col overflow-hidden bg-white">
      {/* Top Header Bar */}
      <header className="h-11 shrink-0 px-4 border-b bg-white flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-base font-extrabold tracking-tight text-slate-900">Agora</span>
            <span className="text-[11px] font-medium text-blue-600">for SPARTA DSMC</span>
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab("config")}
              className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                activeTab === "config"
                  ? "bg-blue-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              1. Config &amp; Grid
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("log")}
              className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                activeTab === "log"
                  ? "bg-blue-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              2. Log Diagnostics
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("results")}
              className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap ${
                activeTab === "results"
                  ? "bg-blue-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              3. Results &amp; Aero
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isAxisym && (
            <span className="px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-700 text-[11px] font-semibold whitespace-nowrap">
              Axisym (y = 0)
            </span>
          )}
          <div className="hidden lg:inline-flex items-center gap-1.5 text-[11px] font-mono tabular-nums">
            <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700">
              Cells <b>{metrics.estTotalCells.toLocaleString()}</b>
            </span>
            {(() => {
              const ratio = metrics.finestDx / Math.max(effectiveAtmo.rec_dx_m, 1e-18);
              const tone =
                ratio <= 1.0
                  ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                  : ratio <= 3.0
                    ? "bg-amber-50 border-amber-200 text-amber-800"
                    : "bg-red-50 border-red-200 text-red-700";
              return (
                <span className={`px-2 py-0.5 rounded-full border ${tone}`}>
                  Δx/rec <b>{ratio.toFixed(2)}×</b>
                </span>
              );
            })()}
          </div>
          {activeTab === "config" && (
            <div className="flex items-center gap-1 pl-2 border-l border-slate-200">
              <button
                type="button"
                onClick={() => setShowLeftPanel((v) => !v)}
                className={`px-2 py-1 rounded border text-[11px] font-medium ${
                  showLeftPanel
                    ? "bg-slate-800 text-white border-slate-800"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                }`}
              >
                Inputs
              </button>
              <button
                type="button"
                onClick={() => setShowRightPanel((v) => !v)}
                className={`px-2 py-1 rounded border text-[11px] font-medium ${
                  showRightPanel
                    ? "bg-slate-800 text-white border-slate-800"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                }`}
              >
                in.sparta
              </button>
            </div>
          )}
          <a
            href={process.env.NEXT_PUBLIC_BMC_URL || "https://buymeacoffee.com/sjlee99"}
            target="_blank"
            rel="noopener noreferrer"
            title="Support Agora on Buy Me a Coffee"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-300/90 hover:bg-amber-300 border border-amber-400/80 text-slate-900 text-[11px] font-semibold whitespace-nowrap transition-colors shadow-sm"
          >
            <svg
              viewBox="0 0 24 24"
              className="w-3.5 h-3.5 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M17 8h1a4 4 0 1 1 0 8h-1" />
              <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
              <line x1="6" x2="6" y1="2" y2="4" />
              <line x1="10" x2="10" y1="2" y2="4" />
              <line x1="14" x2="14" y1="2" y2="4" />
            </svg>
            <span className="hidden sm:inline">Buy me a coffee</span>
          </a>
          <a
            href="https://github.com/jinjiins/Agora"
            target="_blank"
            rel="noopener noreferrer"
            title="View Agora on GitHub (jinjiins/Agora)"
            aria-label="GitHub Repository"
            className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-slate-900 hover:bg-slate-700 text-white border border-slate-900 transition-colors shadow-sm"
          >
            <svg
              viewBox="0 0 24 24"
              className="w-4 h-4 shrink-0"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12Z" />
            </svg>
          </a>
        </div>
      </header>

      {activeTab === "log" ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <LogDashboard
            currentConfig={currentDiagnosticConfig}
            onApplyFeedback={handleApplyFeedback}
          />
        </div>
      ) : activeTab === "results" ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <ResultsAeroPanel
            freestream={{
              dim,
              isAxisym,
              rhoKgM3: effectiveAtmo.rho_kg_m3,
              velocityMs,
              // Flow angle, not geometry rotation: with a rotated body and flow along +x,
              // Fx already is the drag.
              aoaDeg: isAxisym ? 0 : aoaDeg,
              aoaPlane: dim === 3 ? aoaPlane : "xy",
              charLengthM: presetSizeM,
              meanMolarMassGmol: effectiveAtmo.mean_molar_mass_g_mol,
            }}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Config Sidebar */}
          {showLeftPanel && (
            <aside className="w-[340px] xl:w-[376px] shrink-0 border-r border-slate-200 bg-slate-100/70 h-full overflow-y-auto p-3 space-y-2.5 text-sm">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-0.5">
                1. Geometry
              </div>
              <div className="space-y-2 p-3 border border-slate-200 rounded-lg bg-white shadow-sm">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800">Upload .surf File</span>
                  <span className="text-[10px] text-slate-500">Processed locally</span>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".surf,.txt"
                  onChange={handleFileUpload}
                  className="block w-full text-xs"
                />
                {convertedSurfText && (
                  <button
                    type="button"
                    onClick={() => handleDownloadText(convertedSurfText, surfFilename)}
                    className="w-full py-1.5 bg-emerald-600 text-white text-xs font-semibold rounded hover:bg-emerald-700"
                  >
                    Download {surfFilename}
                  </button>
                )}
              </div>

              <DefaultGeometryPanel
                activePresetId={activePresetId}
                sizeM={presetSizeM}
                onSizeChange={handlePresetSizeChange}
                onSelectPreset={(preset) => loadPreset(preset, presetSizeM)}
              />

              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
                2. Flow &amp; Atmosphere
              </div>
              <div className="p-3 border border-slate-200 rounded-lg shadow-sm bg-white space-y-2 text-xs">
                <label className="block">
                  <span className="font-medium text-slate-700">Freestream Velocity (m/s)</span>
                  <input
                    type="number"
                    value={velocityMs}
                    onChange={(e) => setVelocityMs(Number(e.target.value))}
                    className="w-full border border-slate-200 p-1.5 rounded mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                  />
                </label>
                {!isAxisym && (
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      <span className="text-slate-600">Angle of Attack (°)</span>
                      <input
                        type="number"
                        min={-89}
                        max={89}
                        step={1}
                        value={aoaDeg}
                        onChange={(e) =>
                          setAoaDeg(Math.min(89, Math.max(-89, Number(e.target.value) || 0)))
                        }
                        className="w-full border border-slate-200 p-1.5 rounded mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                      />
                    </label>
                    {dim === 3 && (
                      <label>
                        <span className="text-slate-600">Up axis</span>
                        <select
                          value={aoaPlane}
                          onChange={(e) => setAoaPlane(e.target.value as "xy" | "xz")}
                          className="w-full border border-slate-200 p-1.5 rounded mt-0.5 bg-white focus:border-blue-500 focus:outline-none"
                        >
                          <option value="xy">+Y up</option>
                          <option value="xz">+Z up</option>
                        </select>
                      </label>
                    )}
                  </div>
                )}
                <div className={`grid ${dim === 3 ? "grid-cols-3" : "grid-cols-2"} gap-2`}>
                  <label>
                    <span className="text-slate-600">Lv.1 Nx</span>
                    <input
                      type="number"
                      min={1}
                      value={nx}
                      onChange={(e) => setNx(Math.max(1, Number(e.target.value)))}
                      className="w-full border border-slate-200 p-1.5 rounded mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                  <label>
                    <span className="text-slate-600">Lv.1 Ny</span>
                    <input
                      type="number"
                      min={1}
                      value={ny}
                      onChange={(e) => setNy(Math.max(1, Number(e.target.value)))}
                      className="w-full border border-slate-200 p-1.5 rounded mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                  {dim === 3 && (
                    <label>
                      <span className="text-slate-600">Lv.1 Nz</span>
                      <input
                        type="number"
                        min={1}
                        value={nz}
                        onChange={(e) => setNz(Math.max(1, Number(e.target.value)))}
                        className="w-full border border-slate-200 p-1.5 rounded mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                      />
                    </label>
                  )}
                </div>
              </div>

              <AtmospherePanel
                options={atmoOptions}
                atmo={effectiveAtmo}
                atmoSource={atmoSource}
                onChange={setAtmoOptions}
              />

              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
                3. Boundaries &amp; Surface
              </div>
              <BoundaryBoxPanel dim={dim} boundary={boundary} onChange={handleBoundaryChange} />
              <WallConditionPanel wall={wall} onChange={setWall} />
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
                4. Solver &amp; Output
              </div>
              <SimControlPanel
                dim={dim}
                boundary={boundary}
                sim={effectiveSim}
                stepRec={stepRec}
                metrics={metrics}
                atmo={effectiveAtmo}
                onChange={setSim}
              />

              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 px-1 pt-1">
                5. Weighting &amp; Summary
              </div>
              <div className="p-3 border border-slate-200 rounded-lg shadow-sm space-y-2 bg-white text-xs">
                <div className="font-semibold text-slate-800">Auto Grid Accuracy</div>
                <select
                  value={targetErrorPct}
                  onChange={(e) => setTargetErrorPct(Number(e.target.value))}
                  className="w-full border border-slate-200 p-1.5 rounded bg-white focus:border-blue-500 focus:outline-none"
                >
                  <option value={2}>2% - local heat flux</option>
                  <option value={3}>3% - Cd / heat load (Recommended)</option>
                  <option value={5}>5% - quick estimate</option>
                </select>
                <button
                  type="button"
                  disabled={!domainBox}
                  onClick={() => domainBox && applyRecommendedGrid(domainBox, targetErrorPct)}
                  className="w-full border border-slate-200 p-1.5 rounded bg-slate-50 hover:bg-slate-100 disabled:opacity-50"
                >
                  Apply Recommended Grid
                </button>
                {gridRec && (
                  <div className="text-[10px] text-slate-600 space-y-0.5 tabular-nums">
                    <div>
                      Last applied: ~{gridRec.estCells.toLocaleString()} cells, est. grid error Cd{" "}
                      {gridRec.error.cdPct.toFixed(1)}% / heat {gridRec.error.heatPct.toFixed(1)}%
                      {gridRecStale && (
                        <span className="ml-1 font-semibold text-amber-700">(Outdated — re-apply)</span>
                      )}
                    </div>
                    {gridRec.warnings.map((w) => (
                      <div key={w} className="text-amber-700">
                        {w}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-3 border border-slate-200 rounded-lg shadow-sm space-y-2 bg-white text-xs">
                <div className="font-semibold text-slate-800">Particle Weighting (fnum)</div>
                <select
                  value={fnumMode}
                  onChange={(e) => setFnumMode(e.target.value as FnumMode)}
                  className="w-full border border-slate-200 p-1.5 rounded bg-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="weight_volume">
                    Cell Volume (Recommended)
                  </option>
                  <option value="uniform_finest">Uniform (Finest Cell)</option>
                  <option value="budget_limited">Fixed Particle Budget</option>
                </select>

                {fnumMode !== "budget_limited" ? (
                  <label className="block">
                    <span className="text-slate-600">Target PPC</span>
                    <input
                      type="number"
                      min={5}
                      max={200}
                      value={targetPpc}
                      onChange={(e) => setTargetPpc(Number(e.target.value))}
                      className="w-full border border-slate-200 p-1.5 rounded bg-white mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                ) : (
                  <label className="block">
                    <span className="text-slate-600">Max Particle Budget</span>
                    <input
                      type="number"
                      step={100000}
                      value={maxParticles}
                      onChange={(e) => setMaxParticles(Number(e.target.value))}
                      className="w-full border border-slate-200 p-1.5 rounded bg-white mt-0.5 tabular-nums focus:border-blue-500 focus:outline-none"
                    />
                  </label>
                )}
              </div>

              <div className="p-3 bg-white border border-slate-200 rounded-lg shadow-sm text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Grid &amp; Particle Summary</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full border text-[10px] font-semibold ${
                      atmoSource === "backend"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-amber-50 text-amber-700 border-amber-200"
                    }`}
                  >
                    {atmoSource === "backend"
                      ? atmoOptions.model === "ussa1976"
                        ? "US 1976 Live"
                        : "NRLMSIS Live"
                      : "Offline Estimate"}
                  </span>
                </div>

                {/* 2x2 KPI Tiles */}
                <div className="grid grid-cols-2 gap-1.5 tabular-nums">
                  <div className="p-2 rounded-md bg-slate-50 border border-slate-200/80">
                    <div className="text-[10px] text-slate-500 font-medium">MFP (λ)</div>
                    <div className="font-mono font-semibold text-slate-900 text-xs mt-0.5">
                      {effectiveAtmo.mfp_m.toExponential(2)} m
                    </div>
                  </div>
                  <div
                    className={`p-2 rounded-md border ${
                      metrics.finestDx <= effectiveAtmo.rec_dx_m
                        ? "bg-emerald-50/60 border-emerald-200"
                        : metrics.finestDx <= effectiveAtmo.rec_dx_m * 3
                          ? "bg-amber-50/60 border-amber-200"
                          : "bg-red-50/60 border-red-200"
                    }`}
                  >
                    <div className="text-[10px] text-slate-500 font-medium">Min Δx / λ/3</div>
                    <div className="font-mono font-semibold text-slate-900 text-[11px] mt-0.5">
                      {metrics.finestDx.toExponential(1)} / {effectiveAtmo.rec_dx_m.toExponential(1)}
                    </div>
                  </div>
                  <div className="p-2 rounded-md bg-slate-50 border border-slate-200/80">
                    <div className="text-[10px] text-slate-500 font-medium">Base fnum</div>
                    <div className="font-mono font-semibold text-slate-900 text-xs mt-0.5">
                      {effectiveAtmo.fnum.toExponential(2)}
                    </div>
                  </div>
                  <div className="p-2 rounded-md bg-slate-50 border border-slate-200/80">
                    <div className="text-[10px] text-slate-500 font-medium">Est. Particles (Initial)</div>
                    <div className="font-mono font-semibold text-slate-900 text-xs mt-0.5">
                      {effectiveAtmo.est_particles.toLocaleString()}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      ~{effectiveAtmo.est_ram_mb.toFixed(1)} MB · PPC {effectiveAtmo.ppc_finest.toFixed(1)}
                    </div>
                    <div className="text-[9px] text-slate-400 leading-tight mt-0.5">
                      Shock compression raises steady Np ~1.5–5×
                    </div>
                  </div>
                </div>

                {/* λ/3 Uniform Estimate Callout */}
                <div
                  className={`p-2 rounded-md border text-[11px] space-y-1 tabular-nums ${
                    mfpRequirement.reqParticles >= 10_000_000
                      ? "bg-red-50/70 border-red-200"
                      : mfpRequirement.reqParticles >= 1_000_000
                        ? "bg-amber-50/70 border-amber-200"
                        : "bg-emerald-50/70 border-emerald-200"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">
                      λ/3 Estimate (Uniform Grid)
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        mfpRequirement.reqParticles >= 10_000_000
                          ? "bg-red-100 text-red-700"
                          : mfpRequirement.reqParticles >= 1_000_000
                            ? "bg-amber-100 text-amber-800"
                            : "bg-emerald-100 text-emerald-700"
                      }`}
                    >
                      {mfpRequirement.reqRamMb >= 1024
                        ? `~${(mfpRequirement.reqRamMb / 1024).toFixed(1)} GB`
                        : `~${mfpRequirement.reqRamMb.toFixed(1)} MB`}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-slate-700">
                    <span>
                      {domainBox
                        ? `${mfpRequirement.reqNx.toLocaleString()} × ${mfpRequirement.reqNy.toLocaleString()}${
                            dim === 3 ? ` × ${mfpRequirement.reqNz.toLocaleString()}` : ""
                          }`
                        : `${
                            mfpRequirement.reqCells >= 1e9
                              ? mfpRequirement.reqCells.toExponential(2)
                              : mfpRequirement.reqCells.toLocaleString()
                          } cells`}
                    </span>
                    <span className="font-mono font-bold text-slate-900">
                      {mfpRequirement.reqParticles >= 1e9
                        ? mfpRequirement.reqParticles.toExponential(2)
                        : mfpRequirement.reqParticles.toLocaleString()}{" "}
                      ptcls
                    </span>
                  </div>
                  {mfpRequirement.reqParticles >= 10_000_000 && (
                    <p className="text-[10px] text-red-700">
                      ≥10M particles — consider local refinement (Lv.2+).
                    </p>
                  )}
                </div>

                {effectiveAtmo.ppc_finest < 10 && (
                  <p className="text-[11px] text-red-600 font-semibold">
                    ⚠ Finest cell PPC is below 10. Consider switching to Cell Volume weighting.
                  </p>
                )}
              </div>

              <HpcEstimatorPanel
                dim={dim}
                estCells={metrics.estTotalCells}
                estParticles={effectiveAtmo.est_particles}
                totalSteps={effectiveSim.transientSteps + effectiveSim.sampleSteps}
                dynamicBalance={Boolean(sim.dynamicBalance)}
                onToggleDynamicBalance={(enabled) =>
                  setSim((prev) => ({ ...prev, dynamicBalance: enabled }))
                }
              />
            </aside>
          )}

          {/* Center Viewport */}
          <section className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white">
            {/* Compact Toolbar */}
            <div className="shrink-0 px-3 py-1.5 bg-slate-50 border-b flex flex-wrap items-center justify-between gap-2 text-xs">
              {/* Left group: Geometry & Validation */}
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showNormals}
                    onChange={(e) => setShowNormals(e.target.checked)}
                  />
                  Normals
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={transform.invert}
                    onChange={(e) => setTransform({ ...transform, invert: e.target.checked })}
                  />
                  Invert
                </label>
                <label className="flex items-center gap-1">
                  Rotate (°)
                  <input
                    type="number"
                    step={1}
                    value={transform.rotateDeg}
                    onChange={(e) =>
                      setTransform({ ...transform, rotateDeg: Number(e.target.value) })
                    }
                    className="w-14 border rounded px-1 py-0.5 bg-white"
                  />
                </label>
                <label className="flex items-center gap-1">
                  Scale
                  <input
                    type="number"
                    step={0.01}
                    value={transform.scale}
                    onChange={(e) => setTransform({ ...transform, scale: Number(e.target.value) })}
                    className="w-16 border rounded px-1 py-0.5 bg-white"
                  />
                </label>
                <span className="h-4 w-px bg-slate-300" />
                {validation && (
                  <span
                    className={
                      validation.isWatertight
                        ? "text-green-600 font-semibold"
                        : "text-red-600 font-semibold"
                    }
                  >
                    {validation.isWatertight
                      ? "✓ Watertight"
                      : dim === 3
                        ? `⚠ ${validation.openEdges.length} Open / Flipped Edges`
                        : `⚠ ${validation.openPointIds.length} Open Points`}
                  </span>
                )}
              </div>

              {/* Right group: Tool Modes & Box Actions */}
              <div className="flex flex-wrap items-center gap-1.5">
                {dim === 2 ? (
                  <>
                    <div className="flex rounded overflow-hidden border border-slate-300">
                      {(
                        [
                          ["draw", "Draw"],
                          ["edit", "Select / Move"],
                          ["pan", "Pan"],
                        ] as [CanvasToolMode, string][]
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setToolMode(mode)}
                          className={`px-2 py-1 text-[11px] font-medium ${
                            toolMode === mode
                              ? "bg-blue-600 text-white"
                              : "bg-white text-slate-700 hover:bg-slate-100"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setFitTrigger((t) => t + 1)}
                      className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-[11px] font-medium"
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      onClick={handleAutoBox2D}
                      title="Auto-size domain box from geometry, altitude (Kn/MFP), and velocity"
                      className="px-2 py-1 rounded bg-slate-800 text-white hover:bg-slate-700 text-[11px] font-medium"
                    >
                      Auto Domain
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleCreate3DBox(true)}
                      title="Auto-size 3D domain box from geometry, altitude (Kn/MFP), and velocity"
                      className="px-2 py-1 bg-slate-800 text-white rounded hover:bg-slate-700 text-[11px] font-medium"
                    >
                      + Auto Domain Box
                    </button>
                    <button
                      type="button"
                      disabled={!domainBox}
                      onClick={() => handleCreate3DBox(false)}
                      className="px-2 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40 text-[11px] font-medium"
                    >
                      + Add Level {refineRegions.length + 2} Box
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setShowGridLines((v) => !v)}
                  className={`px-2 py-1 rounded border text-[11px] font-medium ${
                    showGridLines
                      ? "bg-slate-800 text-white border-slate-800"
                      : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                  }`}
                >
                  Grid
                </button>

                <button
                  type="button"
                  onClick={handleUndo}
                  className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-[11px] font-medium"
                >
                  Undo
                </button>
                <button
                  type="button"
                  onClick={handleClearBoxes}
                  className="px-2 py-1 rounded border border-red-200 bg-red-50 text-red-700 hover:bg-red-100 text-[11px] font-medium"
                >
                  Clear Boxes
                </button>
              </div>
            </div>

            {/* Canvas Area */}
            <div className="flex-1 min-h-0 relative">
              {dim === 3 && surfData ? (
                <GridCanvas3D
                  surfData={surfData}
                  domainBox={domainBox}
                  refineRegions={refineRegions}
                  selectedLevel={selectedLevel}
                  onSelectLevel={setSelectedLevel}
                  onUpdateBox={handleUpdateBox}
                  nx={nx}
                  ny={ny}
                  nz={nz}
                  showGridLines={showGridLines}
                  showNormals={showNormals}
                  invertNormal={transform.invert}
                  validation={validation}
                  emitFaces={activeEmitFaces}
                />
              ) : (
                <GridCanvas
                  surfData={surfData}
                  domainBox={domainBox}
                  refineRegions={refineRegions}
                  selectedLevel={selectedLevel}
                  onSelectLevel={setSelectedLevel}
                  onAddBox={handleAddBox2D}
                  onUpdateBox={handleUpdateBox}
                  onDeleteBox={handleDeleteBox}
                  toolMode={toolMode}
                  onToolModeChange={setToolMode}
                  nx={nx}
                  ny={ny}
                  showGridLines={showGridLines}
                  currentFinestDx={metrics.finestDx}
                  currentFinestDy={metrics.finestDy}
                  recDxM={effectiveAtmo.rec_dx_m}
                  showNormals={showNormals}
                  transform={transform}
                  isAxisym={isAxisym}
                  showSymmetryAxis={showSymmetryAxis}
                  validation={validation}
                  fitTrigger={fitTrigger}
                  emitFaces={activeEmitFaces}
                />
              )}
            </div>

            {/* Bottom Box Inspector Bar (2D & 3D) */}
            <BoxInspectorBar
              dim={dim}
              isAxisym={isAxisym}
              domainBox={domainBox}
              refineRegions={refineRegions}
              selectedLevel={selectedLevel}
              nx={nx}
              ny={ny}
              nz={nz}
              onSelectLevel={setSelectedLevel}
              onUpdateBox={handleUpdateBox}
              onDeleteBox={handleDeleteBox}
            />
          </section>

          {/* Right Collapsible Script Preview Sidebar (Chrome Remote Desktop style tab) */}
          <div className="relative shrink-0 h-full flex">
            <button
              type="button"
              onClick={() => setShowRightPanel((v) => !v)}
              title={showRightPanel ? "Collapse in.sparta" : "Expand in.sparta"}
              aria-label={showRightPanel ? "Collapse in.sparta" : "Expand in.sparta"}
              className="absolute left-0 top-1/2 -translate-x-full -translate-y-1/2 z-30 w-6 h-14 flex items-center justify-center rounded-l-full bg-white hover:bg-slate-100 text-slate-600 hover:text-slate-900 border border-r-0 border-slate-300 shadow-md transition-colors cursor-pointer"
            >
              <svg
                viewBox="0 0 16 16"
                className="w-3.5 h-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {showRightPanel ? (
                  <path d="M6 3l5 5-5 5" />
                ) : (
                  <path d="M10 3l-5 5 5 5" />
                )}
              </svg>
            </button>

            <aside
              className={`shrink-0 bg-slate-950 h-full flex flex-col overflow-hidden transition-[width] duration-200 ease-in-out ${
                showRightPanel
                  ? "w-[380px] xl:w-[440px] border-l border-slate-800"
                  : "w-0 border-l-0"
              }`}
            >
              <div className="w-[380px] xl:w-[440px] h-full flex flex-col">
                <div className="shrink-0 px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
                  <h2 className="font-semibold text-xs text-slate-200 truncate">
                    in.sparta
                  </h2>
                  <div className="flex gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleCopyScript}
                      className="px-2.5 py-1 bg-slate-800 text-slate-200 border border-slate-700 text-[11px] rounded hover:bg-slate-700"
                    >
                      {copied ? "Copied!" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadText(scriptText, "in.sparta")}
                      className="px-2.5 py-1 bg-blue-600 text-white text-[11px] rounded hover:bg-blue-500"
                    >
                      Download
                    </button>
                  </div>
                </div>
                <SpartaScriptViewer script={scriptText} />
                <div className="shrink-0 px-3 py-2 border-t border-slate-800 bg-slate-900/90 text-[10px] text-slate-400 flex items-center justify-between gap-2">
                  <span>
                    Needs <code className="text-slate-200">air.species</code>
                    {sim.collideModel !== "none" && (
                      <>
                        {" "}&amp;{" "}
                        <code className="text-slate-200">
                          {sim.collideModel === "vhs" ? "air.vhs" : "air.vss"}
                        </code>
                      </>
                    )}{" "}
                    in run folder.
                  </span>
                  <a
                    href="https://github.com/sparta/sparta/tree/master/data"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-400 hover:text-blue-300 underline whitespace-nowrap font-medium"
                  >
                    SPARTA data/ ↗
                  </a>
                </div>
              </div>
            </aside>
          </div>
        </div>
      )}
    </main>
  );
}
