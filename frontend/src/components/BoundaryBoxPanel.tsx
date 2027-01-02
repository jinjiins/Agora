"use client";

import React from "react";
import { BoxBoundary, Dimension, FaceBoundary } from "@/lib/surfParser";

interface Props {
  dim: Dimension;
  boundary: BoxBoundary;
  onChange: (next: BoxBoundary) => void;
}

const FACE_OPTIONS: { value: FaceBoundary; label: string }[] = [
  { value: "o", label: "o (Outflow)" },
  { value: "r", label: "r (Reflect)" },
  { value: "p", label: "p (Periodic)" },
  { value: "s", label: "s (Surface)" },
];

export default function BoundaryBoxPanel({ dim, boundary, onChange }: Props) {
  const handleFaceChange = (face: keyof BoxBoundary, val: FaceBoundary) => {
    const next = { ...boundary, [face]: val };

    const pairMap: Record<keyof BoxBoundary, keyof BoxBoundary> = {
      xlo: "xhi",
      xhi: "xlo",
      ylo: "yhi",
      yhi: "ylo",
      zlo: "zhi",
      zhi: "zlo",
    };
    const opp = pairMap[face];

    if (val === "p") {
      next[opp] = "p";
    } else if (boundary[face] === "p" && next[opp] === "p") {
      next[opp] = "o";
    }

    onChange(next);
  };

  const renderSelect = (
    face: keyof BoxBoundary,
    label: string,
    allowAxisym = false
  ) => (
    <div className="flex flex-col items-center gap-0.5">
      <span className="text-[10px] font-semibold text-gray-500">{label}</span>
      <select
        value={boundary[face]}
        onChange={(e) => handleFaceChange(face, e.target.value as FaceBoundary)}
        className="border rounded px-1 py-0.5 text-[11px] bg-white w-24 text-center"
      >
        {FACE_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
        {allowAxisym && <option value="a">a (Axisym)</option>}
      </select>
    </div>
  );

  return (
    <div className="p-3 border border-slate-200 rounded-lg shadow-sm space-y-2 bg-white text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-800">Boundary Conditions</span>
        <span className="text-[10px] text-gray-500">
          {dim === 2 ? "2D: Z fixed to p" : "3D: All axes"}
        </span>
      </div>

      {dim === 2 && (
        <div className="grid grid-cols-3 gap-1 pb-1">
          {[
            { label: "Open (o)", val: "o" as FaceBoundary },
            { label: "Symmetry (r)", val: "r" as FaceBoundary },
            { label: "Axisym (a)", val: "a" as FaceBoundary },
          ].map((btn) => (
            <button
              key={btn.val}
              type="button"
              onClick={() => handleFaceChange("ylo", btn.val)}
              className={`py-1 rounded border text-[11px] font-medium ${
                boundary.ylo === btn.val
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-white hover:bg-gray-100 text-gray-700"
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      )}

      {dim === 2 && boundary.ylo === "a" && (
        <p className="text-[11px] text-blue-700 bg-blue-50 px-2 py-1 rounded">
          Axisymmetric mode: locks <b>ymin = 0</b> and enables <b>axisymmetric cell weighting</b>.
        </p>
      )}

      <div className="flex flex-col items-center gap-1.5 py-1">
        {renderSelect("yhi", "Y+")}

        <div className="flex items-center justify-center gap-1.5 w-full">
          {renderSelect("xlo", "X-")}
          <div className="flex-1 min-w-[56px] h-14 border-2 border-dashed border-slate-400 rounded bg-white flex flex-col items-center justify-center text-[10px] text-slate-500">
            <span className="font-bold text-slate-700">Box</span>
            <span>{dim}D</span>
          </div>
          {renderSelect("xhi", "X+")}
        </div>

        {renderSelect("ylo", "Y-", dim === 2)}
      </div>

      {dim === 3 && (
        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200">
          {renderSelect("zlo", "Z-")}
          {renderSelect("zhi", "Z+")}
        </div>
      )}
    </div>
  );
}
