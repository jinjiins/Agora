"use client";

import React, { useMemo, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from "recharts";
import {
  ConfigFeedbackPatch,
  DiagnosticConfigContext,
  FeedbackItem,
  ParsedFlowResult,
  ParsedLogResult,
  analyzePostRunFeedback,
  parseSpartaFlowText,
  parseSpartaLogText,
  parseSpartaScript,
} from "@/lib/postRunFeedback";

interface Props {
  currentConfig: DiagnosticConfigContext;
  onApplyFeedback: (patch: ConfigFeedbackPatch, switchToConfig?: boolean) => void;
}

const CATEGORY_LABELS: Record<FeedbackItem["category"], string> = {
  convergence: "Convergence",
  particles: "Particles / fnum",
  collision: "Collisions / Δt",
  sampling: "Sampling",
  local_grid: "Local Grid (Δx/λ)",
};

function severityCardClass(sev: FeedbackItem["severity"]): string {
  if (sev === "error") return "border-red-200 bg-red-50/50";
  if (sev === "warn") return "border-amber-200 bg-amber-50/50";
  if (sev === "info") return "border-slate-200 bg-slate-50/70";
  return "border-emerald-200 bg-emerald-50/30";
}

function severityBadge(sev: FeedbackItem["severity"]): { text: string; cls: string } {
  if (sev === "error") {
    return { text: "Action Needed", cls: "bg-red-100 text-red-700 border-red-200" };
  }
  if (sev === "warn") {
    return { text: "Check", cls: "bg-amber-100 text-amber-800 border-amber-200" };
  }
  if (sev === "info") {
    return { text: "Reference", cls: "bg-slate-100 text-slate-700 border-slate-300" };
  }
  return { text: "Pass", cls: "bg-emerald-100 text-emerald-700 border-emerald-200" };
}

export default function LogDashboard({ currentConfig, onApplyFeedback }: Props) {
  const [configSource, setConfigSource] = useState<"current" | "uploaded">("current");
  const [uploadedConfig, setUploadedConfig] = useState<DiagnosticConfigContext | null>(null);

  const [logData, setLogData] = useState<ParsedLogResult | null>(null);
  const [logFilename, setLogFilename] = useState<string>("");
  const [logParseMode, setLogParseMode] = useState<"backend" | "local" | null>(null);
  const [yKey, setYKey] = useState<string>("Np");
  const [loadingLog, setLoadingLog] = useState(false);

  const [flowData, setFlowData] = useState<ParsedFlowResult | null>(null);
  const [flowFilename, setFlowFilename] = useState<string>("");
  const [flowParseMode, setFlowParseMode] = useState<"backend" | "local" | null>(null);
  const [loadingFlow, setLoadingFlow] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);
  const [copiedSnippetId, setCopiedSnippetId] = useState<string | null>(null);

  const activeConfig =
    configSource === "uploaded" && uploadedConfig ? uploadedConfig : currentConfig;

  const handleUploadConfig = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const text = await file.text();
    const parsed = parseSpartaScript(text, file.name);
    setUploadedConfig(parsed);
    setConfigSource("uploaded");
  };

  const handleUploadLog = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingLog(true);
    setErrorMsg(null);
    setLogFilename(file.name);

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || "";
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${apiUrl}/api/parse-log`, { method: "POST", body: form });
      if (res.ok) {
        const json: ParsedLogResult = await res.json();
        setLogData(json);
        setLogParseMode("backend");
        if (json.columns.includes("Np")) setYKey("Np");
        else if (json.columns.length > 0) setYKey(json.columns[0]);
        return;
      }
      throw new Error("Backend parse-log unavailable");
    } catch {
      try {
        const text = await file.text();
        const parsed = parseSpartaLogText(text);
        if (parsed.total_rows === 0) {
          setErrorMsg("Could not find a SPARTA 'Step ...' table in the uploaded log file.");
          setLogData(null);
          return;
        }
        setLogData(parsed);
        setLogParseMode("local");
        if (parsed.columns.includes("Np")) setYKey("Np");
        else if (parsed.columns.length > 0) setYKey(parsed.columns[0]);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to parse log.sparta");
      }
    } finally {
      setLoadingLog(false);
    }
  };

  const handleUploadFlow = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingFlow(true);
    setErrorMsg(null);
    setFlowFilename(file.name);

    const gridPayload = JSON.stringify({
      dim: activeConfig.dim,
      domainBox: activeConfig.domainBox,
      refineRegions: activeConfig.refineRegions,
      nx: activeConfig.nx,
      ny: activeConfig.ny,
      nz: activeConfig.nz,
      finestDx: activeConfig.finestDx,
      tempK: activeConfig.tempK,
    });

    try {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || "";
      const form = new FormData();
      form.append("file", file);
      form.append("grid_config_json", gridPayload);
      const res = await fetch(`${apiUrl}/api/parse-flow`, { method: "POST", body: form });
      if (res.ok) {
        const json: ParsedFlowResult = await res.json();
        setFlowData(json);
        setFlowParseMode("backend");
        return;
      }
      throw new Error("Backend parse-flow unavailable");
    } catch {
      try {
        const text = await file.text();
        const parsed = parseSpartaFlowText(text, activeConfig);
        setFlowData(parsed);
        setFlowParseMode("local");
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to parse flow dump file.");
        setFlowData(null);
      }
    } finally {
      setLoadingFlow(false);
    }
  };

  const report = useMemo(() => {
    if (!logData && !flowData) return null;
    return analyzePostRunFeedback({
      config: activeConfig,
      log: logData,
      flow: flowData,
    });
  }, [activeConfig, logData, flowData]);

  const triggerApply = (patch: ConfigFeedbackPatch, label: string, switchToConfig = false) => {
    onApplyFeedback(patch, switchToConfig);
    setAppliedNotice(`Applied "${label}" to Tab 1 Config.`);
    setTimeout(() => setAppliedNotice(null), 4000);
  };

  const handleCopySnippet = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSnippetId(id);
      setTimeout(() => setCopiedSnippetId(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const transientMarkerStep =
    logData && logData.reset_step !== null
      ? logData.reset_step
      : activeConfig.transientSteps > 0 && logData && activeConfig.transientSteps <= logData.total_steps
        ? activeConfig.transientSteps
        : null;

  return (
    <div className="h-full flex flex-col p-4 gap-3 overflow-hidden bg-slate-50/40">
      {/* Top Upload & Config Context Bar */}
      <div className="shrink-0 p-3 bg-white border rounded-lg shadow-sm space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Config Source */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-700">1. Reference Config:</span>
            <div className="inline-flex rounded border border-slate-300 overflow-hidden text-[11px]">
              <button
                type="button"
                onClick={() => setConfigSource("current")}
                className={`px-2.5 py-1 font-medium ${
                  configSource === "current"
                    ? "bg-slate-800 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                Current Config (Tab 1)
              </button>
              <button
                type="button"
                onClick={() => setConfigSource("uploaded")}
                className={`px-2.5 py-1 font-medium ${
                  configSource === "uploaded"
                    ? "bg-slate-800 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                Upload in.sparta
              </button>
            </div>
            {configSource === "uploaded" && (
              <input
                type="file"
                accept=".sparta,.in,.txt"
                onChange={handleUploadConfig}
                className="text-[11px] max-w-[200px]"
              />
            )}
          </div>

          {/* Active Config Summary Pill */}
          <div className="flex flex-wrap items-center gap-2 px-2.5 py-1 rounded bg-slate-100 text-[11px] text-slate-700 font-mono">
            <span className="font-sans font-semibold text-slate-800">
              {activeConfig.sourceLabel}
            </span>
            <span className="text-slate-300">|</span>
            <span>{activeConfig.dim}D</span>
            <span>{activeConfig.estTotalCells.toLocaleString()} cells</span>
            <span>
              Trans {activeConfig.transientSteps.toLocaleString()} / Sample{" "}
              {activeConfig.sampleSteps.toLocaleString()}
            </span>
            <span>PPC {activeConfig.targetPpc}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100">
          {/* log.sparta upload */}
          <label className="flex items-center gap-2">
            <span className="font-semibold text-slate-700">2. log.sparta:</span>
            <input
              type="file"
              onChange={handleUploadLog}
              className="text-[11px] max-w-[210px]"
            />
            {logData && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-semibold">
                {logFilename} ({logData.total_rows.toLocaleString()} rows
                {logParseMode === "local" ? ", local" : ""})
              </span>
            )}
          </label>

          {/* optional flow.*.dat upload */}
          <label className="flex items-center gap-2">
            <span className="font-semibold text-slate-700">
              3. flow.*.dat <span className="font-normal text-slate-400">(optional, local Δx/λ &amp; PPC)</span>:
            </span>
            <input
              type="file"
              accept=".dat,.txt,.dump"
              onChange={handleUploadFlow}
              className="text-[11px] max-w-[210px]"
            />
            {flowData && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 text-[10px] font-semibold">
                {flowFilename} ({flowData.active_cells.toLocaleString()} active cells
                {flowParseMode === "local" ? ", local" : ""})
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    setFlowData(null);
                    setFlowFilename("");
                  }}
                  className="ml-1 text-blue-500 hover:text-blue-900"
                  title="Clear flow file"
                >
                  ×
                </button>
              </span>
            )}
          </label>
        </div>

        {(loadingLog || loadingFlow) && (
          <div className="text-[11px] text-blue-600 font-medium">
            {loadingLog ? "Parsing log.sparta..." : "Analyzing flow.*.dat local cells..."}
          </div>
        )}
        {errorMsg && (
          <div className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1">
            ⚠ {errorMsg}
          </div>
        )}
        {appliedNotice && (
          <div className="flex items-center justify-between text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-2.5 py-1 font-medium">
            <span>✓ {appliedNotice}</span>
            <span className="text-emerald-700">
              Switch to Tab 1 (Config &amp; Grid Builder) to review updated settings &amp; script.
            </span>
          </div>
        )}
      </div>

      {/* Empty State */}
      {!logData && !flowData ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="max-w-lg p-6 bg-white border rounded-xl text-center space-y-3 shadow-sm">
            <div className="text-base font-bold text-slate-800">
              Post-Run Convergence &amp; Calibration Feedback
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Upload your SPARTA <code>log.sparta</code> (and optionally <code>flow.*.dat</code>)
              to compare actual simulation behavior against your Config and get 1-click calibration
              fixes.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-left text-[11px] pt-1">
              <div className="p-2.5 rounded border bg-slate-50">
                <div className="font-semibold text-slate-800 mb-0.5">From log.sparta + Config</div>
                <div className="text-slate-600">
                  Actual steady-state step (Np/Ncoll plateau), real avg PPC vs fnum, collision rate
                  check, and sampling noise estimate.
                </div>
              </div>
              <div className="p-2.5 rounded border bg-slate-50">
                <div className="font-semibold text-slate-800 mb-0.5">
                  + flow.*.dat (Optional)
                </div>
                <div className="text-slate-600">
                  Cell-by-cell local Δx/λ_local shock resolution, wake p5 PPC check, 1-click hotspot
                  refinement box, and SPARTA <code>fix adapt</code> snippet.
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 overflow-hidden">
          {/* Left Column: KPI Strip + Convergence Chart */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden">
            {/* KPI Summary Strip */}
            <div className="shrink-0 grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              {logData && (
                <>
                  <div className="p-2.5 bg-white border rounded-lg">
                    <div className="text-[10px] text-slate-500">Steady-State (Np/Ncoll)</div>
                    <div className="font-mono font-bold text-sm text-slate-900 mt-0.5">
                      {logData.is_steady && logData.est_steady_step !== null
                        ? `Step ${Math.round(logData.est_steady_step).toLocaleString()}`
                        : "Not Settled"}
                    </div>
                    <div
                      className={`text-[10px] font-semibold mt-0.5 ${
                        logData.is_steady ? "text-emerald-700" : "text-red-600"
                      }`}
                    >
                      Last 40% CV:{" "}
                      {logData.steady_np_cv_pct !== null
                        ? `${logData.steady_np_cv_pct.toFixed(2)}%`
                        : "N/A"}
                    </div>
                  </div>

                  <div className="p-2.5 bg-white border rounded-lg">
                    <div className="text-[10px] text-slate-500">Actual Avg PPC</div>
                    <div className="font-mono font-bold text-sm text-slate-900 mt-0.5">
                      {report?.actualAvgPpc !== null && report?.actualAvgPpc !== undefined
                        ? report.actualAvgPpc.toFixed(1)
                        : "N/A"}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      Np ≈{" "}
                      {logData.steady_np_mean !== null
                        ? Math.round(logData.steady_np_mean).toLocaleString()
                        : "N/A"}
                    </div>
                  </div>

                  <div className="p-2.5 bg-white border rounded-lg">
                    <div className="text-[10px] text-slate-500">Collisions / Ptcl·Step</div>
                    <div className="font-mono font-bold text-sm text-slate-900 mt-0.5">
                      {logData.coll_per_particle_step !== null
                        ? logData.coll_per_particle_step.toFixed(3)
                        : "N/A"}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      Accept:{" "}
                      {logData.coll_accept_ratio !== null
                        ? `${(logData.coll_accept_ratio * 100).toFixed(1)}%`
                        : "N/A"}
                    </div>
                  </div>
                </>
              )}

              {flowData && flowData.has_dx_mfp ? (
                <div className="p-2.5 bg-white border rounded-lg">
                  <div className="text-[10px] text-slate-500">Local Δx / λ (p95)</div>
                  <div
                    className={`font-mono font-bold text-sm mt-0.5 ${
                      (flowData.dx_mfp_p95 ?? 0) <= 1 / 3
                        ? "text-emerald-700"
                        : (flowData.dx_mfp_p95 ?? 0) <= 1
                          ? "text-amber-700"
                          : "text-red-700"
                    }`}
                  >
                    {(flowData.dx_mfp_p95 ?? 0).toFixed(2)}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {(flowData.under_resolved_pct ?? 0).toFixed(1)}% &gt; λ/3 | p5 PPC:{" "}
                    {flowData.ppc_p05 !== null ? flowData.ppc_p05.toFixed(1) : "N/A"}
                  </div>
                </div>
              ) : (
                <div className="p-2.5 bg-white border rounded-lg">
                  <div className="text-[10px] text-slate-500">Est. Achieved Noise</div>
                  <div className="font-mono font-bold text-sm text-slate-900 mt-0.5">
                    {report?.estAchievedScatterPct !== null &&
                    report?.estAchievedScatterPct !== undefined
                      ? `~${report.estAchievedScatterPct.toFixed(2)}%`
                      : "N/A"}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {logData?.total_cpu_s !== null && logData?.total_cpu_s !== undefined
                      ? `CPU: ${logData.total_cpu_s.toFixed(1)} s`
                      : "Upload flow.*.dat for local check"}
                  </div>
                </div>
              )}
            </div>

            {/* Chart Area */}
            {logData && logData.data.length > 0 ? (
              <div className="flex-1 min-h-[280px] p-3 bg-white border rounded-lg flex flex-col gap-2">
                <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-700">Time-Series:</span>
                    <select
                      value={yKey}
                      onChange={(e) => setYKey(e.target.value)}
                      className="border rounded px-2 py-0.5 bg-white font-mono text-xs"
                    >
                      {logData.columns.map((col) => (
                        <option key={col} value={col}>
                          {col}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-slate-500">
                    {transientMarkerStep !== null && (
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-0.5 bg-amber-500 inline-block" />
                        Config Transient ({Math.round(transientMarkerStep).toLocaleString()})
                      </span>
                    )}
                    {logData.est_steady_step !== null && (
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-0.5 bg-emerald-600 inline-block" />
                        Detected Steady ({Math.round(logData.est_steady_step).toLocaleString()})
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-h-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={logData.data} margin={{ top: 10, right: 20, left: 4, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                      <XAxis dataKey="Step" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} width={76} />
                      <Tooltip />
                      {transientMarkerStep !== null && (
                        <ReferenceLine
                          x={transientMarkerStep}
                          stroke="#f59e0b"
                          strokeDasharray="4 4"
                          strokeWidth={1.5}
                        />
                      )}
                      {logData.est_steady_step !== null && (
                        <ReferenceLine
                          x={logData.est_steady_step}
                          stroke="#059669"
                          strokeDasharray="4 4"
                          strokeWidth={1.5}
                        />
                      )}
                      <Line
                        type="monotone"
                        dataKey={yKey}
                        stroke="#2563eb"
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            ) : (
              <div className="flex-1 p-6 bg-white border rounded-lg flex items-center justify-center text-xs text-slate-500">
                Upload <code>log.sparta</code> to view Np / Ncoll convergence plots alongside your
                local flow.*.dat analysis.
              </div>
            )}
          </div>

          {/* Right Column: Actionable Feedback Panel */}
          <aside className="w-full lg:w-[400px] xl:w-[440px] shrink-0 bg-white border rounded-lg flex flex-col overflow-hidden">
            <div className="shrink-0 px-3 py-2.5 border-b bg-slate-50 flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-slate-900">Config Calibration Feedback</div>
                <div className="text-[10px] text-slate-500">
                  {report
                    ? report.actionableCount > 0
                      ? `${report.actionableCount} suggested adjustment${report.actionableCount > 1 ? "s" : ""} found`
                      : "All checks passed for current run"
                    : ""}
                </div>
              </div>
              {report?.combinedPatch && (
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      triggerApply(report.combinedPatch!, "All Feedback Suggestions", true)
                    }
                    className={`px-2.5 py-1 rounded text-white text-[11px] font-semibold ${
                      (report.combinedComputeMultiplier ?? 1) >= 3
                        ? "bg-amber-600 hover:bg-amber-700"
                        : "bg-emerald-600 hover:bg-emerald-700"
                    }`}
                  >
                    Apply All
                    {report.combinedComputeMultiplier !== null
                      ? ` (~${
                          report.combinedComputeMultiplier >= 10
                            ? Math.round(report.combinedComputeMultiplier)
                            : report.combinedComputeMultiplier.toFixed(1)
                        }× compute)`
                      : ""}
                  </button>
                  {(report.combinedComputeMultiplier ?? 1) >= 3 && (
                    <span className="text-[10px] text-amber-700 font-medium">
                      ⚠ Large runtime increase — review items individually first
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2.5">
              {report?.items.map((item) => {
                const badge = severityBadge(item.severity);
                return (
                  <div
                    key={item.id}
                    className={`p-2.5 rounded-lg border space-y-1.5 text-xs ${severityCardClass(
                      item.severity
                    )}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        {CATEGORY_LABELS[item.category]}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${badge.cls}`}
                      >
                        {badge.text}
                      </span>
                    </div>

                    <div className="font-semibold text-slate-900 leading-snug">{item.title}</div>
                    <div className="text-[11px] text-slate-700 leading-snug">{item.summary}</div>
                    <div className="text-[11px] text-slate-600 leading-snug pt-0.5 border-t border-black/5">
                      <b>Next:</b> {item.recommendation}
                    </div>

                    {item.snippet && (
                      <div className="pt-1">
                        <div className="flex items-center justify-between text-[10px] text-slate-500 mb-0.5">
                          <span>SPARTA dynamic adaptation snippet:</span>
                          <button
                            type="button"
                            onClick={() => handleCopySnippet(item.id, item.snippet!)}
                            className="text-blue-600 hover:underline font-medium"
                          >
                            {copiedSnippetId === item.id ? "Copied!" : "Copy"}
                          </button>
                        </div>
                        <pre className="p-1.5 rounded bg-slate-900 text-emerald-300 text-[10px] font-mono overflow-x-auto whitespace-pre">
                          {item.snippet}
                        </pre>
                      </div>
                    )}

                    {item.patch && item.applyLabel && (
                      <div className="pt-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => triggerApply(item.patch!, item.applyLabel!, false)}
                          className="px-2.5 py-1 rounded bg-slate-900 text-white hover:bg-slate-700 text-[11px] font-semibold"
                        >
                          {item.applyLabel}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
