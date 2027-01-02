"use client";

import React, { useMemo, useState } from "react";
import { Dimension } from "@/lib/surfParser";

type NetworkType = "ib" | "ethernet";

interface Props {
  dim: Dimension;
  estCells: number;
  estParticles: number;
  totalSteps: number;
  dynamicBalance: boolean;
  onToggleDynamicBalance: (enabled: boolean) => void;
}

const HARDWARE_PRESETS = [
  { label: "Workstation", cores: 16, ramGb: 64, net: "ib" as NetworkType },
  { label: "Server 64c", cores: 64, ramGb: 128, net: "ib" as NetworkType },
  { label: "HPC 128c", cores: 128, ramGb: 256, net: "ib" as NetworkType },
];

function snapCoreCount(raw: number, cap: number): number {
  const clamped = Math.max(1, Math.min(cap, Math.round(raw)));
  const nice = [1, 2, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256];
  let best = 1;
  for (const n of nice) {
    if (n <= clamped) best = n;
  }
  return clamped > 256 ? Math.floor(clamped / 32) * 32 : best;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "--";
  if (sec < 60) return `${Math.max(1, Math.round(sec))}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(sec < 600 ? 1 : 0)}m`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 86400).toFixed(1)}d`;
}

export default function HpcEstimatorPanel({
  dim,
  estCells,
  estParticles,
  totalSteps,
  dynamicBalance,
  onToggleDynamicBalance,
}: Props) {
  const [coresPerNode, setCoresPerNode] = useState(64);
  const [ramPerNodeGb, setRamPerNodeGb] = useState(128);
  const [network, setNetwork] = useState<NetworkType>("ib");
  const [copiedCmd, setCopiedCmd] = useState(false);

  const estimate = useMemo(() => {
    const safeCores = Math.max(1, Math.round(coresPerNode || 1));
    const safeRamGb = Math.max(1, ramPerNodeGb || 1);
    const cells = Math.max(1, estCells);
    const particles = Math.max(1, estParticles);
    const steps = Math.max(1, totalSteps);

    // Total RAM including grid, surface, MPI buffers (~1.6x headroom)
    const estRamGb = ((particles * 120 + cells * 300) * 1.6) / (1024 * 1024 * 1024);
    const minNodesRam = Math.max(1, Math.ceil(estRamGb / safeRamGb));

    // SPARTA strong-scaling rule of thumb
    const targetParticlesPerCore = network === "ethernet" ? 60_000 : 25_000;
    const minCellsPerCore = dim === 3 ? 1_200 : 800;

    const maxCoresByParticles = Math.max(1, Math.floor(particles / targetParticlesPerCore));
    const maxCoresByCells = Math.max(1, Math.floor(cells / minCellsPerCore));
    const idealCores = Math.max(1, Math.min(maxCoresByParticles, maxCoresByCells));

    let recNodes = 1;
    let recCores = 1;
    let tasksPerNode = 1;
    let bottleneck: "Memory-limited" | "Cell-limited" | "Particle-limited" = "Particle-limited";

    if (minNodesRam > Math.ceil(idealCores / safeCores)) {
      bottleneck = "Memory-limited";
      recNodes = minNodesRam;
      tasksPerNode = Math.min(
        safeCores,
        Math.max(1, Math.ceil(Math.max(idealCores, minNodesRam) / minNodesRam))
      );
      recCores = recNodes * tasksPerNode;
    } else {
      bottleneck = maxCoresByCells < maxCoresByParticles ? "Cell-limited" : "Particle-limited";
      if (idealCores <= safeCores) {
        recNodes = 1;
        recCores = snapCoreCount(idealCores, safeCores);
        tasksPerNode = recCores;
      } else {
        recNodes = Math.max(1, Math.round(idealCores / safeCores));
        tasksPerNode = safeCores;
        recCores = recNodes * safeCores;
      }
    }

    const particlesPerCore = particles / recCores;
    const cellsPerCore = cells / recCores;

    // Empirical throughput: 1.0e6 (3D/heavy) to 3.0e6 (2D/light) particle-steps/s/core
    const eff = recNodes === 1 ? 0.9 : network === "ib" ? 0.8 : 0.6;
    const lowRate = (dim === 3 ? 0.8e6 : 1.2e6) * eff;
    const highRate = (dim === 3 ? 2.2e6 : 3.2e6) * eff;
    const work = particles * steps;
    const fastSec = work / (recCores * highRate);
    const slowSec = work / (recCores * lowRate);

    const mpiCmd =
      recNodes > 1
        ? `#SBATCH --nodes=${recNodes} --ntasks-per-node=${tasksPerNode}\nmpirun -np ${recCores} spa_mpi -in in.sparta`
        : `mpirun -np ${recCores} spa_mpi -in in.sparta`;

    return {
      estRamGb,
      recNodes,
      recCores,
      tasksPerNode,
      particlesPerCore,
      cellsPerCore,
      bottleneck,
      fastSec,
      slowSec,
      mpiCmd,
      singleNodeBest: recNodes === 1 && idealCores < safeCores,
    };
  }, [coresPerNode, ramPerNodeGb, network, dim, estCells, estParticles, totalSteps]);

  const handleCopyCmd = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(estimate.mpiCmd);
      } else {
        const ta = document.createElement("textarea");
        ta.value = estimate.mpiCmd;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <details className="border border-slate-200 rounded-lg shadow-sm bg-white text-xs">
      <summary className="cursor-pointer select-none px-3 py-2.5 flex items-center justify-between gap-2 font-semibold text-slate-800 hover:bg-slate-50 rounded-lg">
        <span>Parallel &amp; Node Estimator</span>
        <span className="px-1.5 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-[10px] font-mono font-semibold tabular-nums">
          {estimate.recCores}c · {estimate.recNodes}N
        </span>
      </summary>

      <div className="px-3 pb-3 pt-1 border-t border-slate-100 space-y-2.5">
        {/* Hardware Presets */}
        <div className="grid grid-cols-3 gap-1">
          {HARDWARE_PRESETS.map((p) => {
            const active = coresPerNode === p.cores && ramPerNodeGb === p.ramGb;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setCoresPerNode(p.cores);
                  setRamPerNodeGb(p.ramGb);
                  setNetwork(p.net);
                }}
                className={`py-1 rounded border text-[10px] font-medium transition-colors ${
                  active
                    ? "bg-slate-800 text-white border-slate-800"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Custom Node Specs */}
        <div className="grid grid-cols-3 gap-1.5 tabular-nums">
          <label>
            <span className="text-[10px] text-slate-500">Cores/Node</span>
            <input
              type="number"
              min={1}
              max={512}
              value={coresPerNode}
              onChange={(e) => setCoresPerNode(Math.max(1, Number(e.target.value) || 1))}
              className="w-full border border-slate-200 rounded p-1 mt-0.5 bg-white font-mono text-[11px]"
            />
          </label>
          <label>
            <span className="text-[10px] text-slate-500">RAM (GB)</span>
            <input
              type="number"
              min={1}
              max={4096}
              value={ramPerNodeGb}
              onChange={(e) => setRamPerNodeGb(Math.max(1, Number(e.target.value) || 1))}
              className="w-full border border-slate-200 rounded p-1 mt-0.5 bg-white font-mono text-[11px]"
            />
          </label>
          <label>
            <span className="text-[10px] text-slate-500">Network</span>
            <select
              value={network}
              onChange={(e) => setNetwork(e.target.value as NetworkType)}
              className="w-full border border-slate-200 rounded p-1 mt-0.5 bg-white text-[11px]"
            >
              <option value="ib">Local / IB</option>
              <option value="ethernet">Ethernet</option>
            </select>
          </label>
        </div>

        {/* Recommendation KPIs */}
        <div className="grid grid-cols-2 gap-1.5 tabular-nums">
          <div className="p-2 rounded-md bg-blue-50/60 border border-blue-200/80">
            <div className="text-[10px] text-blue-800 font-medium">Recommended</div>
            <div className="font-mono font-bold text-slate-900 text-xs mt-0.5">
              {estimate.recCores} cores ({estimate.recNodes}{" "}
              {estimate.recNodes === 1 ? "node" : "nodes"})
            </div>
            <div className="text-[10px] text-slate-500">{estimate.bottleneck}</div>
          </div>

          <div className="p-2 rounded-md bg-slate-50 border border-slate-200/80">
            <div className="text-[10px] text-slate-500 font-medium">Est. Wall Time</div>
            <div className="font-mono font-bold text-slate-900 text-xs mt-0.5">
              ~{formatDuration(estimate.fastSec)} – {formatDuration(estimate.slowSec)}
            </div>
            <div className="text-[10px] text-slate-500">
              {totalSteps.toLocaleString()} total steps
            </div>
          </div>
        </div>

        <div className="text-[10px] text-slate-600 flex flex-wrap items-center justify-between gap-1 font-mono tabular-nums">
          <span>{Math.round(estimate.particlesPerCore).toLocaleString()} ptcls/core</span>
          <span>·</span>
          <span>{Math.round(estimate.cellsPerCore).toLocaleString()} cells/core</span>
          <span>·</span>
          <span>
            RAM{" "}
            {estimate.estRamGb >= 1
              ? `${estimate.estRamGb.toFixed(2)} GB`
              : `${(estimate.estRamGb * 1024).toFixed(0)} MB`}
          </span>
        </div>

        {estimate.singleNodeBest && (
          <p className="text-[10px] text-slate-500 leading-snug">
            Fits on 1 node — adding extra nodes increases MPI communication overhead.
          </p>
        )}

        {/* Dynamic Load Balance toggle */}
        <label
          className="flex items-center gap-1.5 pt-1 border-t border-slate-100 cursor-pointer text-[11px] text-slate-700"
          title="SPARTA: fix fbal balance <N> 1.1 rcb part"
        >
          <input
            type="checkbox"
            checked={dynamicBalance}
            onChange={(e) => onToggleDynamicBalance(e.target.checked)}
          />
          <span>
            Dynamic load balance (<code>fix balance rcb part</code>)
          </span>
        </label>

        {/* Copyable Launch Command */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-medium text-slate-500">Launch Command</span>
            <button
              type="button"
              onClick={handleCopyCmd}
              className="text-[10px] font-semibold text-blue-600 hover:underline"
            >
              {copiedCmd ? "Copied!" : "Copy"}
            </button>
          </div>
          <pre className="p-2 rounded bg-slate-900 text-emerald-300 font-mono text-[10px] overflow-x-auto whitespace-pre">
            {estimate.mpiCmd}
          </pre>
        </div>
      </div>
    </details>
  );
}
