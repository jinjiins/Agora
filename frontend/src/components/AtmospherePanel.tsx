"use client";

import React from "react";
import { AtmoModelId, AtmoResult, formatNormalizedFractions } from "@/lib/surfParser";

export interface AtmosphereOptions {
  model: AtmoModelId;
  altitudeKm: number;
  lat: number;
  lon: number;
  dateIso: string;
  f107: number;
  f107a: number;
  ap: number;
  selectedSpecies: string[];
  minMoleFraction: number;
}

interface Props {
  options: AtmosphereOptions;
  atmo: AtmoResult | null;
  atmoSource?: "backend" | "fallback";
  onChange: (next: AtmosphereOptions) => void;
}

const ALL_SPECIES = ["N2", "O2", "O", "He", "Ar", "H", "N", "NO"];

const MODEL_BADGE: Record<AtmoModelId, string> = {
  nrlmsis21: "NRLMSIS 2.1",
  nrlmsis20: "NRLMSIS 2.0",
  nrlmsise00: "NRLMSISE-00",
  ussa1976: "US 1976",
};

const SOLAR_PRESETS = [
  { label: "Solar Min", f107: 70, f107a: 70, ap: 4 },
  { label: "Moderate", f107: 140, f107a: 140, ap: 15 },
  { label: "Solar Max", f107: 220, f107a: 220, ap: 30 },
];

export default function AtmospherePanel({ options, atmo, atmoSource, onChange }: Props) {
  const update = (patch: Partial<AtmosphereOptions>) => onChange({ ...options, ...patch });
  const isUssa = options.model === "ussa1976";

  const toggleSpecies = (sp: string) => {
    const exists = options.selectedSpecies.includes(sp);
    const next = exists
      ? options.selectedSpecies.filter((s) => s !== sp)
      : [...options.selectedSpecies, sp];
    if (next.length > 0) update({ selectedSpecies: next });
  };

  const clampAlt = (val: number) => {
    if (!Number.isFinite(val)) return 0;
    return Math.min(Math.max(val, 0), 1000);
  };

  const sortedSpecies = atmo
    ? Object.entries(atmo.mole_fractions).sort((a, b) => b[1] - a[1])
    : [];
  const molePctMap = atmo ? formatNormalizedFractions(atmo.mole_fractions, 2, 100) : {};
  const massPctMap = atmo?.mass_fractions
    ? formatNormalizedFractions(atmo.mass_fractions, 2, 100)
    : {};

  return (
    <div className="p-3 border border-slate-200 rounded-lg shadow-sm bg-white space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-800">Atmosphere Model</span>
        <span
          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
            atmoSource === "backend"
              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
              : atmoSource === "fallback"
                ? "bg-amber-50 text-amber-700 border-amber-200"
                : "bg-blue-50 text-blue-700 border-blue-200"
          }`}
        >
          {atmoSource === "backend"
            ? `${MODEL_BADGE[options.model]} Live`
            : atmoSource === "fallback"
              ? "Offline Estimate"
              : MODEL_BADGE[options.model]}
        </span>
      </div>

      <select
        value={options.model}
        onChange={(e) => update({ model: e.target.value as AtmoModelId })}
        className="w-full border p-1.5 rounded bg-white"
      >
        <option value="nrlmsis21">NRLMSIS 2.1 (with NO)</option>
        <option value="nrlmsis20">NRLMSIS 2.0</option>
        <option value="nrlmsise00">NRLMSISE-00 (Legacy)</option>
        <option value="ussa1976">U.S. Standard Atmosphere 1976</option>
      </select>

      {/* Altitude control */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="altitude-km-input" className="font-medium text-gray-700">
            Altitude (km)
          </label>
          <input
            id="altitude-km-input"
            type="number"
            min={0}
            max={1000}
            step={1}
            value={options.altitudeKm}
            onChange={(e) => update({ altitudeKm: clampAlt(Number(e.target.value)) })}
            className="w-20 border rounded px-1.5 py-0.5 bg-white text-right"
          />
        </div>
        <input
          type="range"
          min={0}
          max={500}
          step={1}
          value={Math.min(options.altitudeKm, 500)}
          onChange={(e) => update({ altitudeKm: Number(e.target.value) })}
          className="w-full"
        />
        <div className="flex justify-between text-[10px] text-gray-400 leading-none">
          <span>0</span>
          <span>100</span>
          <span>250</span>
          <span>500 km</span>
        </div>
        <div className="text-[10px] text-gray-500 text-right">
          {options.altitudeKm > 500
            ? "Above slider range (0–1000 km supported)"
            : "0–1000 km supported via input"}
        </div>
      </div>

      {/* Live readout */}
      {atmo && (
        <div className="p-2 bg-slate-50 border rounded space-y-2">
          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px]">
            <div>
              <span className="text-gray-500">T: </span>
              <b>{atmo.temp_k.toFixed(1)} K</b>
            </div>
            <div>
              <span className="text-gray-500">M̄: </span>
              <b>{atmo.mean_molar_mass_g_mol.toFixed(2)} g/mol</b>
            </div>
            <div>
              <span className="text-gray-500">ρ: </span>
              <b>{atmo.rho_kg_m3.toExponential(2)} kg/m³</b>
            </div>
            <div>
              <span className="text-gray-500">n_ρ: </span>
              <b>{atmo.nrho_m3.toExponential(2)} m⁻³</b>
            </div>
          </div>

          {sortedSpecies.length > 0 && (
            <div className="pt-1 border-t border-slate-200 space-y-1">
              <div className="grid grid-cols-[44px_1fr_54px_54px] gap-1 text-[10px] text-gray-500 font-semibold">
                <span>Species</span>
                <span />
                <span className="text-right" title="Used for SPARTA mixture frac">
                  Mole %
                </span>
                <span className="text-right">Mass %</span>
              </div>
              {sortedSpecies.map(([sp, moleFrac]) => {
                return (
                  <div
                    key={sp}
                    className="grid grid-cols-[44px_1fr_54px_54px] gap-1 items-center text-[11px]"
                  >
                    <span className="font-medium text-gray-800">{sp}</span>
                    <div className="h-1.5 bg-slate-200 rounded overflow-hidden">
                      <div
                        className="h-full bg-blue-500 rounded"
                        style={{ width: `${Math.min(Math.max(moleFrac * 100, 0), 100)}%` }}
                      />
                    </div>
                    <span className="text-right tabular-nums text-gray-800">
                      {molePctMap[sp] ?? "0.00"}%
                    </span>
                    <span className="text-right tabular-nums text-gray-600">
                      {massPctMap[sp] ?? "0.00"}%
                    </span>
                  </div>
                );
              })}
              <div className="grid grid-cols-[44px_1fr_54px_54px] gap-1 items-center text-[10px] font-semibold text-gray-600 pt-1 border-t border-slate-200">
                <span>Total</span>
                <span />
                <span className="text-right tabular-nums">100.00%</span>
                <span className="text-right tabular-nums">100.00%</span>
              </div>
              <div className="text-[10px] text-gray-400">
                SPARTA <code>mixture frac</code> uses Mole % (number fraction).
              </div>
            </div>
          )}
        </div>
      )}

      {/* Collapsible model & species options */}
      <details className="border rounded bg-gray-50/50">
        <summary className="cursor-pointer select-none px-2.5 py-1.5 font-semibold text-gray-700 hover:bg-gray-100 rounded">
          Model &amp; Species Options
        </summary>

        <div className="p-2.5 space-y-2.5 border-t bg-white rounded-b">
          {isUssa ? (
            <div className="p-2 rounded bg-blue-50 border border-blue-200 text-[11px] text-blue-800 leading-snug">
              U.S. Standard Atmosphere 1976 is a 1D altitude-only standard model (no UTC,
              Lat/Lon, or solar activity inputs; N and NO are not included).
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="block">
                  UTC Date &amp; Time
                  <input
                    type="datetime-local"
                    value={options.dateIso}
                    onChange={(e) => update({ dateIso: e.target.value })}
                    className="w-full border p-1 rounded mt-0.5"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label>
                    Latitude (deg)
                    <input
                      type="number"
                      min={-90}
                      max={90}
                      step={1}
                      value={options.lat}
                      onChange={(e) => update({ lat: Number(e.target.value) })}
                      className="w-full border p-1 rounded mt-0.5"
                    />
                  </label>
                  <label>
                    Longitude (deg)
                    <input
                      type="number"
                      min={-180}
                      max={180}
                      step={1}
                      value={options.lon}
                      onChange={(e) => update({ lon: Number(e.target.value) })}
                      className="w-full border p-1 rounded mt-0.5"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="font-medium text-gray-700">Solar &amp; Geomagnetic Activity</div>
                <div className="grid grid-cols-3 gap-1">
                  {SOLAR_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => update({ f107: p.f107, f107a: p.f107a, ap: p.ap })}
                      className={`py-1 rounded border text-[11px] ${
                        options.f107 === p.f107 && options.ap === p.ap
                          ? "bg-blue-600 text-white border-blue-600"
                          : "bg-gray-50 hover:bg-gray-100"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <label>
                    F10.7
                    <input
                      type="number"
                      value={options.f107}
                      onChange={(e) => update({ f107: Number(e.target.value) })}
                      className="w-full border p-1 rounded mt-0.5"
                    />
                  </label>
                  <label>
                    F10.7a
                    <input
                      type="number"
                      value={options.f107a}
                      onChange={(e) => update({ f107a: Number(e.target.value) })}
                      className="w-full border p-1 rounded mt-0.5"
                    />
                  </label>
                  <label>
                    Ap
                    <input
                      type="number"
                      value={options.ap}
                      onChange={(e) => update({ ap: Number(e.target.value) })}
                      className="w-full border p-1 rounded mt-0.5"
                    />
                  </label>
                </div>
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <div className="font-medium text-gray-700">Species</div>
            <div className="flex flex-wrap gap-1.5">
              {ALL_SPECIES.map((sp) => {
                const checked = options.selectedSpecies.includes(sp);
                const disabled =
                  (sp === "NO" && options.model !== "nrlmsis21") ||
                  (sp === "N" && isUssa);
                return (
                  <label
                    key={sp}
                    className={`flex items-center gap-1 px-1.5 py-0.5 border rounded ${
                      disabled
                        ? "opacity-40 cursor-not-allowed"
                        : checked
                          ? "bg-blue-50 border-blue-400 cursor-pointer"
                          : "bg-white cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked && !disabled}
                      disabled={disabled}
                      onChange={() => toggleSpecies(sp)}
                    />
                    <span>{sp}</span>
                  </label>
                );
              })}
            </div>
            <label className="block pt-1">
              Min Mole Fraction Cutoff (filter &amp; renormalize)
              <select
                value={options.minMoleFraction}
                onChange={(e) => update({ minMoleFraction: Number(e.target.value) })}
                className="w-full border p-1 rounded mt-0.5 bg-white"
              >
                <option value={0}>0 (Include all)</option>
                <option value={1e-5}>1e-5 (0.001%)</option>
                <option value={1e-4}>1e-4 (0.01%, Default)</option>
                <option value={1e-3}>1e-3 (0.1%)</option>
                <option value={1e-2}>1e-2 (1%)</option>
              </select>
            </label>
          </div>
        </div>
      </details>
    </div>
  );
}
