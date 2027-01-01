"use client";

import React, { useEffect, useState } from "react";
import { BoxRegion, Dimension } from "@/lib/surfParser";

interface Props {
  dim: Dimension;
  isAxisym: boolean;
  domainBox: BoxRegion | null;
  refineRegions: BoxRegion[];
  selectedLevel: number | null;
  nx: number;
  ny: number;
  nz: number;
  onSelectLevel: (lv: number | null) => void;
  onUpdateBox: (lv: number, next: BoxRegion) => void;
  onDeleteBox: (lv: number) => void;
}

type BoundField = "xmin" | "xmax" | "ymin" | "ymax" | "zmin" | "zmax";

const COLORS = ["#2563eb", "#ea580c", "#16a34a", "#dc2626", "#9333ea"];

function fmt(val: number): string {
  return Number.isFinite(val) ? val.toFixed(4) : "0.0000";
}

function fmtCompact(val: number): string {
  if (!Number.isFinite(val)) return "0";
  const abs = Math.abs(val);
  if (abs === 0) return "0";
  if (abs < 0.001 || abs >= 10000) return val.toExponential(2);
  return val.toFixed(3);
}

export default function BoxInspectorBar({
  dim,
  isAxisym,
  domainBox,
  refineRegions,
  selectedLevel,
  nx,
  ny,
  nz,
  onSelectLevel,
  onUpdateBox,
  onDeleteBox,
}: Props) {
  const selectedBox =
    selectedLevel === 1
      ? domainBox
      : refineRegions.find((r) => r.level === selectedLevel) ?? null;

  const [drafts, setDrafts] = useState<Record<BoundField, string>>({
    xmin: "0.0000",
    xmax: "0.0000",
    ymin: "0.0000",
    ymax: "0.0000",
    zmin: "0.0000",
    zmax: "0.0000",
  });
  const [focusedField, setFocusedField] = useState<BoundField | null>(null);

  useEffect(() => {
    if (!selectedBox) return;
    setDrafts((prev) => ({
      xmin: focusedField === "xmin" ? prev.xmin : fmt(selectedBox.xmin),
      xmax: focusedField === "xmax" ? prev.xmax : fmt(selectedBox.xmax),
      ymin:
        isAxisym && selectedBox.level === 1
          ? "0.0000"
          : focusedField === "ymin"
            ? prev.ymin
            : fmt(selectedBox.ymin),
      ymax: focusedField === "ymax" ? prev.ymax : fmt(selectedBox.ymax),
      zmin: focusedField === "zmin" ? prev.zmin : fmt(selectedBox.zmin),
      zmax: focusedField === "zmax" ? prev.zmax : fmt(selectedBox.zmax),
    }));
  }, [
    selectedBox?.level,
    selectedBox?.xmin,
    selectedBox?.xmax,
    selectedBox?.ymin,
    selectedBox?.ymax,
    selectedBox?.zmin,
    selectedBox?.zmax,
    isAxisym,
    focusedField,
  ]);

  const tryCommit = (field: BoundField, raw: string, finalize: boolean) => {
    if (!selectedBox) return;
    if (isAxisym && selectedBox.level === 1 && field === "ymin") return;

    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    const isValidNum = trimmed !== "" && Number.isFinite(parsed);

    if (!isValidNum) {
      if (finalize) {
        setDrafts((prev) => ({ ...prev, [field]: fmt(selectedBox[field]) }));
      }
      return;
    }

    let val = parsed;
    if (isAxisym && selectedBox.level > 1 && field === "ymin") {
      val = Math.max(0.0, val);
    }

    const next: BoxRegion = { ...selectedBox, [field]: val };
    const eps = 1e-6;
    const axisOk =
      (field === "xmin" && val < selectedBox.xmax - eps) ||
      (field === "xmax" && val > selectedBox.xmin + eps) ||
      (field === "ymin" && val < selectedBox.ymax - eps) ||
      (field === "ymax" && val > selectedBox.ymin + eps) ||
      (field === "zmin" && val < selectedBox.zmax - eps) ||
      (field === "zmax" && val > selectedBox.zmin + eps);

    if (axisOk) {
      onUpdateBox(selectedBox.level, next);
      if (finalize) {
        setDrafts((prev) => ({ ...prev, [field]: fmt(val) }));
      }
    } else if (finalize) {
      setDrafts((prev) => ({ ...prev, [field]: fmt(selectedBox[field]) }));
    }
  };

  const renderCoordInput = (field: BoundField, label: string, locked = false) => (
    <label key={field} className="flex items-center gap-1">
      <span className="text-[11px] font-medium text-slate-600">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        disabled={locked}
        value={locked ? "0.0000" : drafts[field]}
        onFocus={() => setFocusedField(field)}
        onChange={(e) => {
          const raw = e.target.value;
          setDrafts((prev) => ({ ...prev, [field]: raw }));
          tryCommit(field, raw, false);
        }}
        onBlur={(e) => {
          tryCommit(field, e.target.value, true);
          setFocusedField(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            tryCommit(field, (e.target as HTMLInputElement).value, true);
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape" && selectedBox) {
            setDrafts((prev) => ({ ...prev, [field]: fmt(selectedBox[field]) }));
            (e.target as HTMLInputElement).blur();
          }
        }}
        className={`w-[74px] px-1.5 py-0.5 text-[11px] font-mono border rounded ${
          locked
            ? "bg-red-50 text-red-700 border-red-300 cursor-not-allowed"
            : "bg-white text-slate-800 border-slate-300 focus:border-blue-500 focus:outline-none"
        }`}
      />
    </label>
  );

  const hasAnyBox = Boolean(domainBox) || refineRegions.length > 0;
  const yminLocked = Boolean(selectedBox && isAxisym && selectedBox.level === 1);

  const lx = selectedBox ? Math.max(0, selectedBox.xmax - selectedBox.xmin) : 0;
  const ly = selectedBox
    ? Math.max(0, selectedBox.ymax - (yminLocked ? 0.0 : selectedBox.ymin))
    : 0;
  const lz = selectedBox ? Math.max(0, selectedBox.zmax - selectedBox.zmin) : 0;

  return (
    <div className="shrink-0 border-t bg-slate-50 px-3 py-2 text-xs space-y-1.5">
      {/* Top Row: Box Chips */}
      <div className="flex flex-wrap items-center gap-1.5 min-h-[24px]">
        {!hasAnyBox ? (
          <span className="text-[11px] text-slate-500">
            {dim === 2
              ? "Drag on canvas or click '+ Auto Box' to define create_box (Lv.1)"
              : "Click '+ Create Domain Box' to define create_box (Lv.1)"}
          </span>
        ) : (
          <>
            {domainBox && (
              <button
                type="button"
                onClick={() => onSelectLevel(selectedLevel === 1 ? null : 1)}
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                  selectedLevel === 1
                    ? "bg-slate-900 text-white border-slate-900 shadow-sm"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                }`}
              >
                <span
                  className="inline-block w-2 h-2 rounded-full"
                  style={{ backgroundColor: selectedLevel === 1 ? "#ffffff" : "#111827" }}
                />
                <span>Lv.1 create_box</span>
                {isAxisym && (
                  <span
                    className={`text-[10px] px-1 rounded ${
                      selectedLevel === 1 ? "bg-red-500/80 text-white" : "bg-red-100 text-red-700"
                    }`}
                  >
                    y=0
                  </span>
                )}
              </button>
            )}

            {refineRegions.map((r, i) => {
              const color = COLORS[i % COLORS.length];
              const isSel = selectedLevel === r.level;
              const ratio = dim === 3 ? `${r.cx}×${r.cy}×${r.cz}` : `${r.cx}×${r.cy}`;
              return (
                <button
                  key={r.level}
                  type="button"
                  onClick={() => onSelectLevel(isSel ? null : r.level)}
                  className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-medium transition-colors ${
                    isSel
                      ? "text-white shadow-sm"
                      : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                  }`}
                  style={isSel ? { backgroundColor: color, borderColor: color } : undefined}
                >
                  <span
                    className="inline-block w-2 h-2 rounded-full"
                    style={{ backgroundColor: isSel ? "#ffffff" : color }}
                  />
                  <span>
                    Lv.{r.level} ({ratio})
                  </span>
                </button>
              );
            })}

            {!selectedBox && (
              <span className="text-[11px] text-slate-400 ml-1">
                Select a box to edit bounds & split ratio
              </span>
            )}
          </>
        )}
      </div>

      {/* Bottom Row: Inline Selected Box Editor */}
      {selectedBox && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            {renderCoordInput("xmin", "Xmin")}
            {renderCoordInput("xmax", "Xmax")}
            {renderCoordInput("ymin", "Ymin", yminLocked)}
            {yminLocked && (
              <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-200 text-[10px] font-semibold">
                y=0 locked
              </span>
            )}
            {renderCoordInput("ymax", "Ymax")}
            {dim === 3 && (
              <>
                {renderCoordInput("zmin", "Zmin")}
                {renderCoordInput("zmax", "Zmax")}
              </>
            )}

            {selectedBox.level > 1 && (
              <div className="flex items-center gap-1.5 pl-2 ml-1 border-l border-slate-300">
                {(dim === 3 ? (["cx", "cy", "cz"] as const) : (["cx", "cy"] as const)).map(
                  (axis) => (
                    <label key={axis} className="flex items-center gap-1">
                      <span className="text-[11px] font-medium text-blue-800">
                        {axis === "cx" ? "Cx" : axis === "cy" ? "Cy" : "Cz"}
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={16}
                        value={selectedBox[axis]}
                        onChange={(e) => {
                          const v = Math.min(16, Math.max(1, Math.round(Number(e.target.value) || 1)));
                          onUpdateBox(selectedBox.level, { ...selectedBox, [axis]: v });
                        }}
                        className="w-11 px-1 py-0.5 text-[11px] border border-blue-300 rounded bg-white text-center"
                      />
                    </label>
                  )
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <span className="text-[11px] text-slate-600 font-mono">
              {dim === 3
                ? `${fmtCompact(lx)} × ${fmtCompact(ly)} × ${fmtCompact(lz)} m`
                : `${fmtCompact(lx)} × ${fmtCompact(ly)} m`}
            </span>
            {selectedBox.level === 1 && (
              <span className="text-[11px] text-slate-500 font-mono">
                Δx={fmtCompact(lx / Math.max(nx, 1))}, Δy={fmtCompact(ly / Math.max(ny, 1))}
                {dim === 3 ? `, Δz=${fmtCompact(lz / Math.max(nz, 1))}` : ""}
              </span>
            )}
            <button
              type="button"
              onClick={() => onDeleteBox(selectedBox.level)}
              className="px-2 py-0.5 rounded border border-red-300 bg-red-50 text-red-700 hover:bg-red-100 text-[11px] font-medium"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
