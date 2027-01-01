"use client";

import React, { useState } from "react";
import { Dimension } from "@/lib/surfParser";
import {
  DEFAULT_GEOMETRIES,
  DefaultGeometryId,
  DefaultGeometryPreset,
} from "@/lib/defaultGeometries";

interface Props {
  activePresetId: DefaultGeometryId | null;
  sizeM: number;
  onSizeChange: (nextSize: number) => void;
  onSelectPreset: (preset: DefaultGeometryPreset) => void;
}

export default function DefaultGeometryPanel({
  activePresetId,
  sizeM,
  onSizeChange,
  onSelectPreset,
}: Props) {
  const [tabDim, setTabDim] = useState<Dimension>(2);
  const filtered = DEFAULT_GEOMETRIES.filter((p) => p.dim === tabDim);

  return (
    <div className="p-3 border border-slate-200 rounded-lg bg-white shadow-sm space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">Geometry Presets</span>
        <div className="flex gap-1">
          {([2, 3] as Dimension[]).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setTabDim(d)}
              className={`px-2 py-0.5 rounded border text-[11px] font-medium ${
                tabDim === d
                  ? "bg-slate-800 text-white border-slate-800"
                  : "bg-white hover:bg-gray-100 text-gray-700"
              }`}
            >
              {d}D
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <label htmlFor="preset-size-input" className="text-gray-700">
          Characteristic Size L (m)
        </label>
        <input
          id="preset-size-input"
          type="number"
          min={0.01}
          step={0.1}
          value={sizeM}
          onChange={(e) => onSizeChange(Number(e.target.value))}
          className="w-24 border rounded px-1.5 py-0.5 bg-white text-right"
        />
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        {filtered.map((preset) => {
          const isActive = activePresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectPreset(preset)}
              className={`p-1.5 rounded border text-left transition-colors ${
                isActive
                  ? "bg-blue-600 text-white border-blue-600"
                  : "bg-white hover:bg-blue-50 hover:border-blue-300 text-gray-800 border-gray-200"
              }`}
            >
              <div className="font-semibold leading-tight">{preset.label}</div>
              <div
                className={`text-[10px] leading-tight mt-0.5 ${
                  isActive ? "text-blue-100" : "text-gray-500"
                }`}
              >
                {preset.description}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
