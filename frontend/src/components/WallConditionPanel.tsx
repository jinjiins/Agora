"use client";

import React from "react";
import { WallCondition, WallModel } from "@/lib/surfParser";

interface Props {
  wall: WallCondition;
  onChange: (next: WallCondition) => void;
}

export default function WallConditionPanel({ wall, onChange }: Props) {
  const update = (patch: Partial<WallCondition>) => onChange({ ...wall, ...patch });

  return (
    <div className="p-3 border border-slate-200 rounded-lg shadow-sm space-y-2 bg-white text-xs">
      <div className="font-semibold text-slate-800">Surface Interaction</div>

      <select
        value={wall.model}
        onChange={(e) => update({ model: e.target.value as WallModel })}
        className="w-full border p-1 rounded bg-white"
      >
        <option value="diffuse">Diffuse (Isothermal)</option>
        <option value="cll">CLL (Cercignani-Lampis-Lord)</option>
        <option value="specular">Specular (Perfect Reflection)</option>
        <option value="vanish">Vanish (Absorbing)</option>
      </select>

      {(wall.model === "diffuse" || wall.model === "cll") && (
        <label className="block">
          Wall Temperature T_w (K)
          <input
            type="number" min={1} step={10} value={wall.tempK}
            onChange={(e) => update({ tempK: Math.max(1, Number(e.target.value)) })}
            className="w-full border p-1 rounded bg-white mt-0.5"
          />
        </label>
      )}

      {wall.model === "diffuse" && (
        <label className="block">
          <div className="flex items-center justify-between">
            <span>
              Accommodation α: <b>{wall.acc.toFixed(2)}</b>
            </span>
            <span className="text-[10px] text-gray-500">0 specular · 1 diffuse</span>
          </div>
          <input
            type="range" min={0} max={1} step={0.05} value={wall.acc}
            onChange={(e) => update({ acc: Number(e.target.value) })}
            className="w-full"
          />
        </label>
      )}

      {wall.model === "cll" && (
        <div className="grid grid-cols-3 gap-1.5">
          <label>
            α_n
            <input
              type="number" min={0} max={1} step={0.05} value={wall.accN}
              onChange={(e) => update({ accN: Number(e.target.value) })}
              className="w-full border p-1 rounded bg-white mt-0.5"
            />
          </label>
          <label>
            α_t
            <input
              type="number" min={0} max={1} step={0.05} value={wall.accT}
              onChange={(e) => update({ accT: Number(e.target.value) })}
              className="w-full border p-1 rounded bg-white mt-0.5"
            />
          </label>
          <label>
            α_rot
            <input
              type="number" min={0} max={1} step={0.05} value={wall.accRot}
              onChange={(e) => update({ accRot: Number(e.target.value) })}
              className="w-full border p-1 rounded bg-white mt-0.5"
            />
          </label>
        </div>
      )}
    </div>
  );
}
