"use client";

import React from "react";
import {
  AtmoResult,
  BoxBoundary,
  CollideModel,
  Dimension,
  EmitFace,
  GridMetrics,
  RegionInsideMode,
  SimConfig,
  StepRecommendation,
} from "@/lib/surfParser";

interface Props {
  dim: Dimension;
  boundary: BoxBoundary;
  sim: SimConfig;
  stepRec: StepRecommendation;
  metrics: GridMetrics;
  atmo: AtmoResult;
  onChange: (next: SimConfig) => void;
}

const FACE_LABELS: Record<EmitFace, string> = {
  xlo: "X-",
  xhi: "X+",
  ylo: "Y-",
  yhi: "Y+",
  zlo: "Z-",
  zhi: "Z+",
};

function statusBadgeClass(status: "ok" | "warn" | "error"): string {
  if (status === "error") return "bg-red-100 text-red-700 border-red-200";
  if (status === "warn") return "bg-amber-100 text-amber-800 border-amber-200";
  return "bg-emerald-100 text-emerald-700 border-emerald-200";
}

function statusLabel(status: "ok" | "warn" | "error"): string {
  if (status === "error") return "Critical";
  if (status === "warn") return "Warning";
  return "OK";
}

export default function SimControlPanel({
  dim,
  boundary,
  sim,
  stepRec,
  metrics,
  atmo,
  onChange,
}: Props) {
  const update = (patch: Partial<SimConfig>) => onChange({ ...sim, ...patch });

  const faces: EmitFace[] =
    dim === 3 ? ["xlo", "xhi", "ylo", "yhi", "zlo", "zhi"] : ["xlo", "xhi", "ylo", "yhi"];

  const toggleEmitFace = (face: EmitFace) => {
    const exists = sim.emitFaces.includes(face);
    const next = exists
      ? sim.emitFaces.filter((f) => f !== face)
      : [...sim.emitFaces, face];
    update({ emitFaces: next });
  };

  const setAutoMode = (auto: boolean) => {
    if (auto) {
      update({ autoSteps: true });
    } else {
      update({
        autoSteps: false,
        transientSteps: stepRec.recTransientSteps,
        sampleSteps: stepRec.recSampleSteps,
        sampleEvery: stepRec.recSampleEvery,
        statsInterval: stepRec.recStatsInterval,
      });
    }
  };

  return (
    <div className="p-3 border border-slate-200 rounded-lg shadow-sm space-y-2.5 bg-white text-xs">
      <div className="font-semibold text-slate-800">Solver &amp; Output</div>

      <label className="block">
        Collision Model
        <select
          value={sim.collideModel}
          onChange={(e) => update({ collideModel: e.target.value as CollideModel })}
          className="w-full border p-1 rounded bg-white mt-0.5"
        >
          <option value="vss">VSS (air.vss, Recommended)</option>
          <option value="vhs">VHS (air.vhs)</option>
          <option value="none">None (Free Molecular)</option>
        </select>
      </label>

      {sim.collideModel !== "none" && (
        <div className="space-y-1">
          <label
            className="flex items-center gap-1.5 cursor-pointer"
            title="SPARTA: collide_modify vibrate smooth"
          >
            <input
              type="checkbox"
              checked={sim.vibrateSmooth}
              onChange={(e) => update({ vibrateSmooth: e.target.checked })}
            />
            <span>Smooth vibrational relaxation</span>
          </label>
          <label
            className="flex items-center gap-1.5 cursor-pointer"
            title="SPARTA: collide_modify nearcp yes 10"
          >
            <input
              type="checkbox"
              checked={sim.nearCollisionPartner ?? true}
              onChange={(e) => update({ nearCollisionPartner: e.target.checked })}
            />
            <span>Near-neighbor collisions (nearcp)</span>
          </label>
        </div>
      )}

      <div className="space-y-1">
        <div className="font-medium text-gray-700" title="SPARTA: fix emit/face">
          Inflow Boundaries
        </div>
        <div className={`grid ${dim === 3 ? "grid-cols-6" : "grid-cols-4"} gap-1`}>
          {faces.map((face) => {
            const isOpen = boundary[face] === "o";
            const active = isOpen && sim.emitFaces.includes(face);
            return (
              <button
                key={face}
                type="button"
                disabled={!isOpen}
                title={
                  isOpen
                    ? `Emit particles from ${face}`
                    : `${face} boundary is '${boundary[face]}' (must be 'o')`
                }
                onClick={() => toggleEmitFace(face)}
                className={`py-1 rounded border text-[11px] font-medium transition-colors ${
                  !isOpen
                    ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
                    : active
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-white text-gray-700 border-gray-300 hover:bg-emerald-50"
                }`}
              >
                {FACE_LABELS[face]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1 pt-0.5">
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="SPARTA: create_particles air n 0"
        >
          <input
            type="checkbox"
            checked={sim.createInitialParticles}
            onChange={(e) => update({ createInitialParticles: e.target.checked })}
          />
          <span>Initialize freestream particles</span>
        </label>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="SPARTA: balance_grid rcb cell"
        >
          <input
            type="checkbox"
            checked={sim.balanceGrid}
            onChange={(e) => update({ balanceGrid: e.target.checked })}
          />
          <span>Load balance (RCB)</span>
        </label>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="SPARTA: read_surf ... clip"
        >
          <input
            type="checkbox"
            checked={sim.clipSurf}
            onChange={(e) => update({ clipSurf: e.target.checked })}
          />
          <span>Clip surface to domain</span>
        </label>
      </div>

      <label className="flex items-center justify-between gap-2">
        <span className="text-gray-700">Refinement cell rule</span>
        <select
          value={sim.regionInside}
          onChange={(e) => update({ regionInside: e.target.value as RegionInsideMode })}
          className="border rounded px-1.5 py-0.5 bg-white"
        >
          <option value="any">any corner</option>
          <option value="all">all corners</option>
        </select>
      </label>

      <div className="pt-1.5 border-t border-emerald-200/70 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-gray-700">Run &amp; Sampling Steps</div>
          <div className="inline-flex rounded border border-emerald-300 overflow-hidden text-[11px]">
            <button
              type="button"
              onClick={() => setAutoMode(true)}
              className={`px-2 py-0.5 font-semibold transition-colors ${
                sim.autoSteps
                  ? "bg-emerald-600 text-white"
                  : "bg-white text-gray-600 hover:bg-emerald-50"
              }`}
            >
              Auto
            </button>
            <button
              type="button"
              onClick={() => setAutoMode(false)}
              className={`px-2 py-0.5 font-semibold transition-colors ${
                !sim.autoSteps
                  ? "bg-slate-800 text-white"
                  : "bg-white text-gray-600 hover:bg-slate-100"
              }`}
            >
              Manual
            </button>
          </div>
        </div>

        {sim.autoSteps ? (
          <div className="p-2 rounded border border-emerald-200 bg-white space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
              <div className="p-1.5 rounded bg-emerald-50/70 border border-emerald-100">
                <div className="text-[10px] text-gray-500">Warm-up (Transient)</div>
                <div className="font-mono font-semibold text-emerald-950 text-xs">
                  {sim.transientSteps.toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500">
                  ~{stepRec.recFlowThroughs.toFixed(1)} domain passes
                </div>
              </div>
              <div className="p-1.5 rounded bg-emerald-50/70 border border-emerald-100">
                <div className="text-[10px] text-gray-500">Averaging (Sample)</div>
                <div className="font-mono font-semibold text-emerald-950 text-xs">
                  {sim.sampleSteps.toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500">
                  ~{stepRec.recScatterPct.toFixed(1)}% noise
                </div>
              </div>
              <div className="p-1.5 rounded bg-emerald-50/70 border border-emerald-100">
                <div className="text-[10px] text-gray-500">Sample Every</div>
                <div className="font-mono font-semibold text-emerald-950 text-xs">
                  {sim.sampleEvery}
                </div>
                <div className="text-[10px] text-slate-500">independent steps</div>
              </div>
              <div className="p-1.5 rounded bg-emerald-50/70 border border-emerald-100">
                <div className="text-[10px] text-gray-500">Log Interval (Stats)</div>
                <div className="font-mono font-semibold text-emerald-950 text-xs">
                  {sim.statsInterval.toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500">
                  ~{stepRec.recLogRows} log rows
                </div>
              </div>
            </div>

            <div className="text-[10px] text-slate-500 leading-snug space-y-0.5">
              <div>
                Auto-set from flow, grid, and <code>fnum</code> (PPC {atmo.ppc_finest.toFixed(1)}).
              </div>
              {!metrics.hasDomainBox && (
                <div className="text-amber-700">
                  Define a domain box (Auto Box or Draw) for exact warm-up steps.
                </div>
              )}
              {atmo.ppc_finest < 10 && (
                <div className="text-amber-700">
                  Low PPC ({atmo.ppc_finest.toFixed(1)}) from current <code>fnum</code>: sampling
                  steps were increased automatically.
                </div>
              )}
              {stepRec.speedRatio > 0 && stepRec.speedRatio < 1 && (
                <div className="text-slate-600">
                  Low-speed flow (S={stepRec.speedRatio.toFixed(2)}): switch to Manual for more
                  samples if velocity looks noisy.
                </div>
              )}
            </div>

            <details className="border-t border-slate-100 pt-1 text-[10px] text-slate-600">
              <summary className="cursor-pointer select-none font-medium text-slate-500 hover:text-slate-700">
                Calculation details
              </summary>
              <div className="pt-1 space-y-0.5 leading-snug">
                <div>
                  <b>Flow-through:</b> τ = {stepRec.tauFlowS.toExponential(2)} s (
                  {stepRec.stepsPerFlow.toLocaleString()} steps/pass, target{" "}
                  {stepRec.targetFlowThroughs}×)
                </div>
                <div>
                  <b>Decorrelation:</b> ~{stepRec.corrSteps} steps (
                  {stepRec.corrDriver === "collision"
                    ? "collision time τ_coll"
                    : "cell transit τ_cell"}
                  )
                </div>
                <div>
                  <b>Sampling:</b> {stepRec.recIndepSamples.toLocaleString()} independent snapshots
                  (
                  {stepRec.sampleLimitedBy === "flow_through"
                    ? "≥ 1 domain pass"
                    : `≤ 1% noise @ PPC ${atmo.ppc_finest.toFixed(1)}`}
                  )
                </div>
                {sim.dumpSurf && (
                  <div className="text-slate-400">
                    Surface averaging (<code>ave/surf</code>) stays Nevery=1 so wall impacts are
                    never skipped.
                  </div>
                )}
              </div>
            </details>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
              <label>
                Transient Steps
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={sim.transientSteps}
                  onChange={(e) =>
                    update({ transientSteps: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full border p-1 rounded bg-white mt-0.5"
                />
              </label>
              <label>
                Sample Steps
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={sim.sampleSteps}
                  onChange={(e) =>
                    update({ sampleSteps: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full border p-1 rounded bg-white mt-0.5"
                />
              </label>
              <label>
                Sample Every
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={sim.sampleEvery}
                  onChange={(e) =>
                    update({ sampleEvery: Math.max(1, Number(e.target.value) || 1) })
                  }
                  className="w-full border p-1 rounded bg-white mt-0.5"
                />
              </label>
              <label>
                Stats Interval
                <input
                  type="number"
                  min={1}
                  step={10}
                  value={sim.statsInterval}
                  onChange={(e) =>
                    update({ statsInterval: Math.max(1, Number(e.target.value) || 1) })
                  }
                  className="w-full border p-1 rounded bg-white mt-0.5"
                />
              </label>
            </div>

            <div className="p-2 rounded border border-slate-200 bg-white space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-700">Manual Check</span>
                <button
                  type="button"
                  onClick={() => setAutoMode(true)}
                  className="text-[10px] font-semibold text-emerald-700 hover:underline"
                >
                  Reset to Auto ({stepRec.recTransientSteps.toLocaleString()} /{" "}
                  {stepRec.recSampleSteps.toLocaleString()})
                </button>
              </div>
              <div className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Warm-up</span>
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-slate-900">
                      {stepRec.currentFlowThroughs.toFixed(1)} passes
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                        stepRec.transientStatus
                      )}`}
                    >
                      {statusLabel(stepRec.transientStatus)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Sample Interval</span>
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-slate-900">
                      Every {sim.sampleEvery} (rec ~{stepRec.corrSteps})
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                        stepRec.correlationStatus
                      )}`}
                    >
                      {statusLabel(stepRec.correlationStatus)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Est. Noise</span>
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-slate-900">
                      {Number.isFinite(stepRec.currentScatterPct)
                        ? `~${stepRec.currentScatterPct.toFixed(2)}%`
                        : "Off"}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                        stepRec.scatterStatus
                      )}`}
                    >
                      {statusLabel(stepRec.scatterStatus)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-600">Log Output</span>
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium text-slate-900">
                      ~{stepRec.currentLogRows.toLocaleString()} rows
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                        stepRec.statsStatus
                      )}`}
                    >
                      {statusLabel(stepRec.statsStatus)}
                    </span>
                  </span>
                </div>
              </div>

              {stepRec.warnings.length > 0 && (
                <div className="pt-1 border-t border-slate-100 space-y-1">
                  {stepRec.warnings.map((w, idx) => (
                    <div
                      key={idx}
                      className={`text-[10px] leading-snug ${
                        w.level === "error"
                          ? "text-red-700 font-medium"
                          : w.level === "warn"
                            ? "text-amber-700"
                            : "text-slate-500"
                      }`}
                    >
                      {w.level === "error" ? "⚠ " : w.level === "warn" ? "• " : "ℹ "}
                      {w.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-1.5 pt-0.5">
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={sim.dumpGrid}
                onChange={(e) => update({ dumpGrid: e.target.checked })}
              />
              <span>Flow field (flow.*.dat)</span>
            </label>
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={sim.dumpSurf}
                onChange={(e) => update({ dumpSurf: e.target.checked })}
              />
              <span>Surface flux (surf.*.dat)</span>
            </label>
          </div>
          {dim === 3 && sim.dumpGrid && (
            <label
              className="flex items-center gap-1.5 pl-4 cursor-pointer text-[11px] text-slate-600"
              title="Dumps only cells near the symmetry mid-plane (region slice_mid + group gslice) so large 3D flow files stay small enough for the browser viewer."
            >
              <input
                type="checkbox"
                checked={Boolean(sim.dumpGridSliceOnly)}
                onChange={(e) => update({ dumpGridSliceOnly: e.target.checked })}
              />
              <span>3D center-slice only (keeps flow.*.dat small for viewer)</span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
