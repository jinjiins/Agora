from datetime import datetime
from functools import lru_cache
import io
import json
import math
from typing import Any, List, Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
import numpy as np
from pydantic import BaseModel
from pymsis import msis
import trimesh
import ussa1976

app = FastAPI(title="SPARTA-Forge DSMC API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9-]+\.[a-zA-Z0-9-]+\.ts\.net)(:\d+)?$",
    allow_methods=["*"],
    allow_headers=["*"],
)

SPECIES_INDEX = {
    "N2": 1,
    "O2": 2,
    "O": 3,
    "He": 4,
    "H": 5,
    "Ar": 6,
    "N": 7,
    "NO": 9,  # NRLMSIS 2.1 only
}

SPECIES_MOLAR_MASS = {
    "N2": 28.0134,
    "O2": 31.9988,
    "O": 15.9994,
    "He": 4.002602,
    "H": 1.00794,
    "Ar": 39.948,
    "N": 14.0067,
    "NO": 30.0061,
}

USSA76_SPECIES = ("N2", "O2", "O", "He", "H", "Ar")

MODEL_TO_MSIS_VERSION = {
    "nrlmsis21": 2.1,
    "nrlmsis20": 2.0,
    "nrlmsise00": 0,
}

MSIS_VERSION_TO_MODEL = {
    2.1: "nrlmsis21",
    2.0: "nrlmsis20",
    0: "nrlmsise00",
}

UNIT_TO_METER = {
    "m": 1.0,
    "cm": 0.01,
    "mm": 0.001,
    "inch": 0.0254,
}


@lru_cache(maxsize=1)
def _get_ussa1976_table():
    z_grid = np.arange(0.0, 1_000_001.0, 1000.0)
    ds = ussa1976.compute(z=z_grid, variables=["t", "rho", "n"])
    t_vals = np.asarray(ds["t"].values, dtype=float)
    rho_vals = np.asarray(ds["rho"].values, dtype=float)
    species_map = {
        sp: np.asarray(ds["n"].sel(s=sp).values, dtype=float)
        for sp in USSA76_SPECIES
    }
    return z_grid, t_vals, rho_vals, species_map


def _interp_positive(z_m: float, z_grid: np.ndarray, y_grid: np.ndarray) -> float:
    idx = int(np.searchsorted(z_grid, z_m))
    if idx <= 0:
        return float(max(y_grid[0], 0.0))
    if idx >= len(z_grid):
        return float(max(y_grid[-1], 0.0))
    z0, z1 = float(z_grid[idx - 1]), float(z_grid[idx])
    y0, y1 = float(y_grid[idx - 1]), float(y_grid[idx])
    w = (z_m - z0) / (z1 - z0) if z1 > z0 else 0.0
    if y0 > 0.0 and y1 > 0.0:
        return float(math.exp((1.0 - w) * math.log(y0) + w * math.log(y1)))
    return float(max((1.0 - w) * y0 + w * y1, 0.0))


def eval_ussa1976(altitude_km: float) -> tuple[float, float, dict[str, float]]:
    z_m = min(max(altitude_km, 0.0), 1000.0) * 1000.0
    z_grid, t_vals, rho_vals, species_map = _get_ussa1976_table()
    temp_k = float(np.interp(z_m, z_grid, t_vals))
    rho = _interp_positive(z_m, z_grid, rho_vals)
    species_n = {sp: _interp_positive(z_m, z_grid, arr) for sp, arr in species_map.items()}
    return rho, temp_k, species_n


class AtmoRequest(BaseModel):
    dim: Literal[2, 3] = 2
    altitude_km: float = 100.0
    velocity_ms: float = 7500.0
    atmo_model: Literal["nrlmsis21", "nrlmsis20", "nrlmsise00", "ussa1976"] | None = None
    msis_version: Literal[2.1, 2.0, 0] = 2.1
    lat: float = 0.0
    lon: float = 0.0
    date_iso: str = "2026-01-01T12:00:00"
    f107: float = 140.0
    f107a: float = 140.0
    ap: float = 15.0
    selected_species: List[str] = ["N2", "O2", "O", "He", "Ar"]
    min_mole_fraction: float = 1e-4
    domain_volume_m3: float = 1.0
    lv1_cell_vol_m3: float = 4e-4
    finest_dx_m: float = 0.02
    finest_dy_m: float = 0.02
    finest_dz_m: float = 1.0
    est_total_cells: int = 2500
    target_ppc: int = 20
    fnum_mode: Literal["weight_volume", "uniform_finest", "budget_limited"] = "weight_volume"
    max_particles: int = 2_000_000
    is_axisym: bool = False


@app.post("/api/atmosphere")
def compute_atmosphere(req: AtmoRequest):
    alt_km = min(max(req.altitude_km, 0.0), 1000.0)
    model_id = req.atmo_model or MSIS_VERSION_TO_MODEL.get(req.msis_version, "nrlmsis21")

    if model_id == "ussa1976":
        rho, temp_k, ussa_species = eval_ussa1976(alt_km)
        active_species = {
            sp: float(ussa_species[sp])
            for sp in req.selected_species
            if sp in ussa_species and ussa_species[sp] > 0.0
        }
    else:
        msis_ver = MODEL_TO_MSIS_VERSION.get(model_id, 2.1)
        date_str = req.date_iso.strip()
        if date_str.endswith("Z"):
            date_str = date_str[:-1]
        try:
            parsed_dt = datetime.fromisoformat(date_str)
        except ValueError:
            try:
                parsed_dt = datetime.fromisoformat(f"{date_str}:00")
            except ValueError:
                parsed_dt = datetime.fromisoformat("2026-01-01T12:00:00")

        dt = np.datetime64(parsed_dt)
        msis_out = msis.run(
            dates=[dt],
            lons=[req.lon],
            lats=[req.lat],
            alts=[alt_km],
            f107s=[req.f107],
            f107as=[req.f107a],
            aps=[[req.ap] * 7],
            version=msis_ver,
        )
        arr = np.asarray(msis_out, dtype=float)
        raw = np.nan_to_num(arr.reshape(-1, arr.shape[-1])[0], nan=0.0)
        rho = float(raw[0])
        temp_k = float(raw[10])

        active_species = {
            sp: float(raw[SPECIES_INDEX[sp]])
            for sp in req.selected_species
            if sp in SPECIES_INDEX and float(raw[SPECIES_INDEX[sp]]) > 0.0
        }

    raw_total_n = sum(active_species.values())

    filtered = {
        sp: val
        for sp, val in active_species.items()
        if raw_total_n > 0 and (val / raw_total_n) >= req.min_mole_fraction
    }
    if not filtered and active_species:
        top_sp = max(active_species, key=active_species.get)
        filtered = {top_sp: active_species[top_sp]}

    total_nrho = sum(filtered.values())
    mole_fractions = {
        sp: (val / total_nrho if total_nrho > 0 else 0.0)
        for sp, val in filtered.items()
    }
    weighted_m = {
        sp: mole_fractions[sp] * SPECIES_MOLAR_MASS.get(sp, 28.9647)
        for sp in filtered
    }
    mean_molar_mass = sum(weighted_m.values()) or 28.9647
    mass_fractions = {
        sp: (weighted_m[sp] / mean_molar_mass if mean_molar_mass > 0 else 0.0)
        for sp in filtered
    }

    # VHS air reference values
    d_ref, t_ref, omega = 4.17e-10, 273.0, 0.77
    d_eff_sq = (d_ref ** 2) * ((t_ref / max(temp_k, 1.0)) ** (omega - 0.5))
    mfp_m = (
        1.0 / (math.sqrt(2.0) * math.pi * d_eff_sq * total_nrho)
        if total_nrho > 0
        else 0.0
    )

    rec_dx = mfp_m / 3.0
    min_cell_len = (
        min(req.finest_dx_m, req.finest_dy_m, req.finest_dz_m)
        if req.dim == 3
        else min(req.finest_dx_m, req.finest_dy_m)
    )
    min_cell_len = max(min_cell_len, 1e-9)
    mean_mass_kg = (mean_molar_mass * 1e-3) / 6.02214076e23
    c_mp = math.sqrt(2.0 * 1.380649e-23 * max(temp_k, 1.0) / max(mean_mass_kg, 1e-30))
    dt_cfl = min_cell_len / max(req.velocity_ms + c_mp, 1.0)
    dt_coll = (mfp_m / max(c_mp, 1.0)) / 3.0
    rec_dt = min(dt_cfl, dt_coll)

    finest_vol = max(
        req.finest_dx_m * req.finest_dy_m * (req.finest_dz_m if req.dim == 3 else 1.0),
        1e-24,
    )

    # Axisymmetric uniform modes pair with `weight cell radius/only` (w = r)
    swept = 2.0 * math.pi if (req.dim == 2 and req.is_axisym) else 1.0

    if req.fnum_mode == "weight_volume":
        fnum = total_nrho / max(req.target_ppc, 1)
        est_particles = req.est_total_cells * req.target_ppc
        ppc_finest = float(req.target_ppc)
        ppc_coarsest = float(req.target_ppc)
    elif req.fnum_mode == "uniform_finest":
        fnum = (total_nrho * swept * finest_vol) / max(req.target_ppc, 1)
        est_particles = (total_nrho * swept * req.domain_volume_m3) / max(fnum, 1e-30)
        ppc_finest = float(req.target_ppc)
        ppc_coarsest = float(req.target_ppc * (req.lv1_cell_vol_m3 / finest_vol))
    else:
        fnum = (total_nrho * swept * req.domain_volume_m3) / max(req.max_particles, 1)
        est_particles = float(req.max_particles)
        ppc_finest = (total_nrho * swept * finest_vol) / max(fnum, 1e-30)
        ppc_coarsest = (total_nrho * swept * req.lv1_cell_vol_m3) / max(fnum, 1e-30)

    est_ram_mb = (est_particles * 120.0) / (1024.0 * 1024.0)

    return {
        "rho_kg_m3": rho,
        "temp_k": temp_k,
        "nrho_m3": total_nrho,
        "mole_fractions": mole_fractions,
        "mass_fractions": mass_fractions,
        "mean_molar_mass_g_mol": mean_molar_mass,
        "model_used": model_id,
        "mfp_m": mfp_m,
        "rec_dx_m": rec_dx,
        "rec_dt_s": rec_dt,
        "fnum": fnum,
        "est_particles": int(est_particles),
        "est_ram_mb": est_ram_mb,
        "ppc_finest": ppc_finest,
        "ppc_coarsest": ppc_coarsest,
    }


@app.post("/api/convert-stl")
async def convert_stl_to_surf(
    file: UploadFile = File(...),
    unit: str = Form("m"),
):
    if unit not in UNIT_TO_METER:
        raise HTTPException(status_code=400, detail=f"Unsupported unit: {unit}")

    raw_bytes = await file.read()
    try:
        mesh = trimesh.load(
            io.BytesIO(raw_bytes),
            file_type="stl",
            force="mesh",
            process=True,
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to parse STL: {e}")

    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        raise HTTPException(status_code=400, detail="No valid triangular mesh found.")

    mesh.update_faces(mesh.nondegenerate_faces())
    mesh.remove_unreferenced_vertices()

    scale_factor = UNIT_TO_METER[unit]
    if scale_factor != 1.0:
        mesh.apply_scale(scale_factor)

    verts = mesh.vertices
    faces = mesh.faces
    extents = mesh.extents

    lines = [
        f"# SPARTA 3D surface file converted from {file.filename} (unit: {unit} -> m)",
        "",
        f"{len(verts)} points",
        f"{len(faces)} triangles",
        "",
        "Points",
        "",
    ]
    for idx, (x, y, z) in enumerate(verts, start=1):
        lines.append(f"{idx} {x:.8f} {y:.8f} {z:.8f}")

    lines.extend(["", "Triangles", ""])
    for idx, (p1, p2, p3) in enumerate(faces, start=1):
        lines.append(f"{idx} {p1 + 1} {p2 + 1} {p3 + 1}")

    surf_filename = (
        file.filename.rsplit(".", 1)[0] + ".surf"
        if file.filename
        else "converted.surf"
    )

    return {
        "filename": surf_filename,
        "surf_content": "\n".join(lines) + "\n",
        "n_points": int(len(verts)),
        "n_triangles": int(len(faces)),
        "is_watertight": bool(mesh.is_watertight),
        "applied_scale": scale_factor,
        "size_m": [float(extents[0]), float(extents[1]), float(extents[2])],
    }


def _detect_series_steady(
    steps: list[float],
    vals: list[float],
    cv_limit_pct: float = 2.0,
    drift_limit_pct: float = 3.0,
) -> tuple[float | None, float | None, float | None, bool, float | None]:
    n = len(vals)
    if n < 6:
        mean_v = float(sum(vals) / n) if n > 0 else None
        return mean_v, None, None, False, None

    # Last 40%: long enough for the slow, correlated fluctuation of small-particle runs
    tail_start = max(0, min(n - 4, int(n * 0.6)))
    tail = vals[tail_start:]
    ref_mean = float(sum(tail) / len(tail))
    if ref_mean <= 0.0:
        return ref_mean, 0.0, 0.0, True, steps[0]

    ref_std = math.sqrt(sum((x - ref_mean) ** 2 for x in tail) / len(tail))
    ref_cv_pct = (ref_std / ref_mean) * 100.0

    half = max(1, len(tail) // 2)
    h1_mean = sum(tail[:half]) / half
    h2_mean = sum(tail[half:]) / max(1, len(tail) - half)
    drift_pct = ((h2_mean - h1_mean) / ref_mean) * 100.0

    # Scatter alone is not a trend: more warm-up cannot remove it. Row-to-row noise gives
    # the drift expected by chance; a ramp barely changes it, so real drift still fails.
    diff2 = sum((b - a) ** 2 for a, b in zip(tail, tail[1:])) / max(1, len(tail) - 1)
    noise_pct = math.sqrt(0.5 * diff2) / ref_mean * 100.0
    drift_tol = max(drift_limit_pct, 6.0 * noise_pct / math.sqrt(len(tail)))
    is_steady = (ref_cv_pct <= cv_limit_pct) and (abs(drift_pct) <= drift_tol)
    if not is_steady:
        return ref_mean, ref_cv_pct, drift_pct, False, None

    win = max(3, min(10, n // 10))
    win_cv_limit = max(cv_limit_pct * 1.25, 2.5)
    mean_tol = min(0.15, max(0.03, 2.0 * ref_cv_pct / 100.0))
    steady_idx = max(0, n - win)
    for j in range(n - win, -1, -1):
        seg = vals[j : j + win]
        seg_mean = sum(seg) / win
        seg_std = math.sqrt(sum((x - seg_mean) ** 2 for x in seg) / win)
        mean_err = abs(seg_mean - ref_mean) / ref_mean
        seg_cv = (seg_std / ref_mean) * 100.0
        if mean_err <= mean_tol and seg_cv <= win_cv_limit:
            steady_idx = j
        else:
            break

    return ref_mean, ref_cv_pct, drift_pct, True, float(steps[steady_idx])


@app.post("/api/parse-log")
async def parse_sparta_log(file: UploadFile = File(...)):
    content = (await file.read()).decode("utf-8", errors="ignore")
    headers: list[str] = []
    all_rows: list[dict[str, float]] = []
    in_table = False
    step_offset = 0.0
    prev_raw_step: float | None = None
    last_cont_step: float | None = None
    reset_step: float | None = None

    for raw in content.splitlines():
        line = raw.strip()
        if not line:
            in_table = False
            continue

        parts = line.split()
        if parts[0] == "Step" and len(parts) >= 2:
            headers = parts
            in_table = True
            continue

        if in_table:
            if len(parts) != len(headers):
                in_table = False
                continue
            try:
                vals = [float(p) for p in parts]
                row = dict(zip(headers, vals))
                if "Step" in row:
                    raw_step = row["Step"]
                    if prev_raw_step is not None and raw_step < prev_raw_step:
                        step_offset = last_cont_step if last_cont_step is not None else 0.0
                        if reset_step is None and step_offset > 0:
                            reset_step = step_offset
                    cont_step = raw_step + step_offset
                    prev_raw_step = raw_step
                    if last_cont_step is not None and cont_step == last_cont_step:
                        continue
                    row["Step"] = cont_step
                    last_cont_step = cont_step
                all_rows.append(row)
            except ValueError:
                in_table = False

    total_rows = len(all_rows)
    total_steps = float(all_rows[-1]["Step"]) if all_rows and "Step" in all_rows[-1] else 0.0

    steps = [r.get("Step", float(i)) for i, r in enumerate(all_rows)]
    col_lookup = {h.lower(): h for h in headers}
    np_col = col_lookup.get("np")
    ncoll_col = col_lookup.get("ncoll")
    natt_col = col_lookup.get("nattempt")
    nscoll_col = col_lookup.get("nscoll")
    cpu_col = col_lookup.get("cpu")

    steady_np_mean = None
    steady_np_cv = None
    np_tail_drift = None
    is_steady = False
    est_steady_step = None

    if np_col and total_rows >= 6:
        np_vals = [r[np_col] for r in all_rows]
        steady_np_mean, steady_np_cv, np_tail_drift, np_steady, np_step = _detect_series_steady(
            steps, np_vals, cv_limit_pct=5.0, drift_limit_pct=2.0
        )
        is_steady = np_steady
        est_steady_step = np_step
    elif np_col and total_rows > 0:
        steady_np_mean = float(all_rows[-1][np_col])

    steady_ncoll_mean = None
    steady_ncoll_cv = None
    if ncoll_col and total_rows >= 6:
        ncoll_vals = [r[ncoll_col] for r in all_rows]
        tail_ncoll = ncoll_vals[max(0, min(total_rows - 4, int(total_rows * 0.8))) :]
        rough_mean = sum(tail_ncoll) / len(tail_ncoll)
        poisson_cv = max(3.0, 250.0 / math.sqrt(max(rough_mean, 1.0)))
        steady_ncoll_mean, steady_ncoll_cv, _, ncoll_steady, ncoll_step = _detect_series_steady(
            steps, ncoll_vals, cv_limit_pct=poisson_cv, drift_limit_pct=5.0
        )
        if rough_mean > 0:
            if is_steady and ncoll_steady and est_steady_step is not None and ncoll_step is not None:
                est_steady_step = max(est_steady_step, ncoll_step)
            elif is_steady and not ncoll_steady and rough_mean >= 20.0:
                is_steady = False
                est_steady_step = None

    tail_slice = all_rows[max(0, min(total_rows - 4, int(total_rows * 0.8))) :] if total_rows > 0 else []
    steady_nattempt_mean = (
        float(sum(r[natt_col] for r in tail_slice) / len(tail_slice))
        if natt_col and tail_slice
        else None
    )
    steady_nscoll_mean = (
        float(sum(r[nscoll_col] for r in tail_slice) / len(tail_slice))
        if nscoll_col and tail_slice
        else None
    )
    total_cpu_s = float(all_rows[-1][cpu_col]) if cpu_col and all_rows else None

    coll_per_particle_step = (
        (2.0 * steady_ncoll_mean) / steady_np_mean
        if steady_ncoll_mean is not None and steady_np_mean and steady_np_mean > 0
        else None
    )
    coll_accept_ratio = (
        steady_ncoll_mean / steady_nattempt_mean
        if steady_ncoll_mean is not None and steady_nattempt_mean and steady_nattempt_mean > 0
        else None
    )

    chart_rows = all_rows
    if len(chart_rows) > 500:
        stride = len(chart_rows) // 500
        chart_rows = chart_rows[::stride] + [chart_rows[-1]]

    return {
        "columns": [h for h in headers if h != "Step"],
        "data": chart_rows,
        "total_rows": total_rows,
        "total_steps": total_steps,
        "reset_step": reset_step,
        "est_steady_step": est_steady_step,
        "is_steady": is_steady,
        "steady_np_mean": steady_np_mean,
        "steady_np_cv_pct": steady_np_cv,
        "np_tail_drift_pct": np_tail_drift,
        "steady_ncoll_mean": steady_ncoll_mean,
        "steady_ncoll_cv_pct": steady_ncoll_cv,
        "steady_nattempt_mean": steady_nattempt_mean,
        "steady_nscoll_mean": steady_nscoll_mean,
        "coll_per_particle_step": coll_per_particle_step,
        "coll_accept_ratio": coll_accept_ratio,
        "total_cpu_s": total_cpu_s,
    }


def _cell_size_from_grid_config(
    x: float,
    y: float,
    z: float,
    cfg: dict[str, Any],
    fallback_len: float,
) -> float:
    dim = int(cfg.get("dim", 2))
    box = cfg.get("domainBox")
    if not box:
        return fallback_len
    nx = max(int(cfg.get("nx", 50)), 1)
    ny = max(int(cfg.get("ny", 50)), 1)
    nz = max(int(cfg.get("nz", 1)), 1) if dim == 3 else 1
    dx = max(float(box.get("xmax", 1.0)) - float(box.get("xmin", 0.0)), 1e-9) / nx
    dy = max(float(box.get("ymax", 1.0)) - float(box.get("ymin", 0.0)), 1e-9) / ny
    dz = (
        max(float(box.get("zmax", 1.0)) - float(box.get("zmin", 0.0)), 1e-9) / nz
        if dim == 3
        else 1.0
    )

    for reg in cfg.get("refineRegions") or []:
        inside_x = float(reg.get("xmin", 0.0)) <= x <= float(reg.get("xmax", 0.0))
        inside_y = float(reg.get("ymin", 0.0)) <= y <= float(reg.get("ymax", 0.0))
        inside_z = (
            True
            if dim == 2
            else float(reg.get("zmin", 0.0)) <= z <= float(reg.get("zmax", 0.0))
        )
        if inside_x and inside_y and inside_z:
            dx /= max(int(reg.get("cx", 1)), 1)
            dy /= max(int(reg.get("cy", 1)), 1)
            if dim == 3:
                dz /= max(int(reg.get("cz", 1)), 1)

    return min(dx, dy, dz) if dim == 3 else min(dx, dy)


@app.post("/api/parse-flow")
async def parse_sparta_flow(
    file: UploadFile = File(...),
    grid_config_json: str = Form(""),
):
    content = (await file.read()).decode("utf-8", errors="ignore")
    cfg: dict[str, Any] = {}
    if grid_config_json.strip():
        try:
            cfg = json.loads(grid_config_json)
        except json.JSONDecodeError:
            cfg = {}

    lines = content.splitlines()
    last_cells_header_idx = -1
    last_timestep: float | None = None
    last_bounds: list[tuple[float, float]] = []

    i = 0
    n_lines = len(lines)
    while i < n_lines:
        stripped = lines[i].strip()
        if stripped.startswith("ITEM: TIMESTEP") and i + 1 < n_lines:
            try:
                last_timestep = float(lines[i + 1].strip())
            except ValueError:
                pass
            i += 2
            continue
        if stripped.startswith("ITEM: BOX BOUNDS") and i + 3 < n_lines:
            b_list: list[tuple[float, float]] = []
            for k in range(1, 4):
                p = lines[i + k].strip().split()
                if len(p) >= 2:
                    try:
                        b_list.append((float(p[0]), float(p[1])))
                    except ValueError:
                        pass
            if b_list:
                last_bounds = b_list
            i += 4
            continue
        if stripped.startswith("ITEM: CELLS"):
            last_cells_header_idx = i
        i += 1

    if last_cells_header_idx < 0:
        raise HTTPException(
            status_code=400,
            detail="No 'ITEM: CELLS' section found in the uploaded flow dump file.",
        )

    col_names = lines[last_cells_header_idx].strip().split()[2:]
    col_idx = {name: idx for idx, name in enumerate(col_names)}

    xc_i = col_idx.get("xc")
    yc_i = col_idx.get("yc")
    zc_i = col_idx.get("zc")
    xlo_i, xhi_i = col_idx.get("xlo"), col_idx.get("xhi")
    ylo_i, yhi_i = col_idx.get("ylo"), col_idx.get("yhi")
    zlo_i, zhi_i = col_idx.get("zlo"), col_idx.get("zhi")
    is_3d = (zc_i is not None) or (int(cfg.get("dim", 2)) == 3)

    # Identify n (local PPC), nrho (number density), temp (temperature) columns
    def _find_col(candidates: list[str]) -> int | None:
        for c in candidates:
            if c in col_idx:
                return col_idx[c]
        return None

    fgrid_cols = [c for c in col_names if c.startswith("f_fgrid[")]
    n_i = _find_col(["n", "f_fgrid[1]", "c_cgrid[1]"])
    nrho_i = _find_col(["nrho", "f_fgrid[2]", "c_cgrid[2]"])
    temp_i = _find_col(
        ["temp", "f_fgrid[6]" if (is_3d or len(fgrid_cols) >= 7) else "f_fgrid[5]", "c_ctherm[1]"]
    )

    data_rows: list[list[float]] = []
    for raw in lines[last_cells_header_idx + 1 :]:
        s = raw.strip()
        if not s:
            continue
        if s.startswith("ITEM:"):
            break
        parts = s.split()
        if len(parts) < len(col_names):
            continue
        try:
            data_rows.append([float(p) for p in parts[: len(col_names)]])
        except ValueError:
            continue

    total_cells = len(data_rows)
    if total_cells == 0:
        raise HTTPException(status_code=400, detail="No cell data rows parsed from flow file.")

    # Estimate fallback cell size if no grid config and no xlo/xhi
    fallback_len = float(cfg.get("finestDx", 0.0) or 0.0)
    if fallback_len <= 0.0 and len(last_bounds) >= 2:
        lx = max(last_bounds[0][1] - last_bounds[0][0], 1e-9)
        ly = max(last_bounds[1][1] - last_bounds[1][0], 1e-9)
        if is_3d and len(last_bounds) >= 3:
            lz = max(last_bounds[2][1] - last_bounds[2][0], 1e-9)
            fallback_len = (lx * ly * lz / max(total_cells, 1)) ** (1.0 / 3.0)
        else:
            fallback_len = math.sqrt((lx * ly) / max(total_cells, 1))
    if fallback_len <= 0.0:
        fallback_len = 0.02

    d_ref, t_ref, omega = 4.17e-10, 273.0, 0.77
    fallback_temp = float(cfg.get("tempK", 200.0) or 200.0)

    ppcs: list[float] = []
    ratios: list[float] = []
    under_coords: list[tuple[float, float, float, float]] = []
    low_ppc_count = 0
    under_count = 0
    severe_count = 0

    for row in data_rows:
        n_val = row[n_i] if n_i is not None else 0.0
        nrho_val = row[nrho_i] if nrho_i is not None else 0.0
        if n_val <= 0.0 and nrho_val <= 0.0:
            continue

        x = row[xc_i] if xc_i is not None else (0.5 * (row[xlo_i] + row[xhi_i]) if xlo_i is not None and xhi_i is not None else 0.0)
        y = row[yc_i] if yc_i is not None else (0.5 * (row[ylo_i] + row[yhi_i]) if ylo_i is not None and yhi_i is not None else 0.0)
        z = row[zc_i] if zc_i is not None else (0.5 * (row[zlo_i] + row[zhi_i]) if zlo_i is not None and zhi_i is not None else 0.0)

        if n_i is not None and n_val > 0.0:
            ppcs.append(n_val)
            if n_val < 10.0:
                low_ppc_count += 1

        if nrho_i is not None and nrho_val > 0.0:
            t_local = row[temp_i] if (temp_i is not None and row[temp_i] > 1.0) else fallback_temp
            d_eff_sq = (d_ref ** 2) * ((t_ref / max(t_local, 1.0)) ** (omega - 0.5))
            mfp_local = 1.0 / (math.sqrt(2.0) * math.pi * d_eff_sq * nrho_val)

            if xlo_i is not None and xhi_i is not None and ylo_i is not None and yhi_i is not None:
                dx_c = abs(row[xhi_i] - row[xlo_i])
                dy_c = abs(row[yhi_i] - row[ylo_i])
                if is_3d and zlo_i is not None and zhi_i is not None:
                    cell_len = min(dx_c, dy_c, abs(row[zhi_i] - row[zlo_i]))
                else:
                    cell_len = min(dx_c, dy_c)
            else:
                cell_len = _cell_size_from_grid_config(x, y, z, cfg, fallback_len)

            ratio = cell_len / max(mfp_local, 1e-18)
            ratios.append(ratio)
            if ratio > (1.0 / 3.0):
                under_count += 1
                under_coords.append((x, y, z, cell_len))
            if ratio > 1.0:
                severe_count += 1

    active_cells = max(len(ppcs), len(ratios))
    ppc_arr = np.asarray(ppcs, dtype=float) if ppcs else None
    ratio_arr = np.asarray(ratios, dtype=float) if ratios else None

    hotspot_bounds = None
    if under_coords:
        xs = [c[0] for c in under_coords]
        ys = [c[1] for c in under_coords]
        zs = [c[2] for c in under_coords]
        pad_c = max(c[3] for c in under_coords)
        hotspot_bounds = {
            "xmin": round(min(xs) - pad_c, 6),
            "xmax": round(max(xs) + pad_c, 6),
            "ymin": round(min(ys) - pad_c, 6),
            "ymax": round(max(ys) + pad_c, 6),
            "zmin": round(min(zs) - pad_c, 6) if is_3d else -0.5,
            "zmax": round(max(zs) + pad_c, 6) if is_3d else 0.5,
        }

    return {
        "timestep": last_timestep,
        "dim": 3 if is_3d else 2,
        "total_cells": total_cells,
        "active_cells": active_cells,
        "has_ppc": ppc_arr is not None,
        "has_dx_mfp": ratio_arr is not None,
        "ppc_min": float(np.min(ppc_arr)) if ppc_arr is not None else None,
        "ppc_p05": float(np.percentile(ppc_arr, 5)) if ppc_arr is not None else None,
        "ppc_median": float(np.median(ppc_arr)) if ppc_arr is not None else None,
        "ppc_mean": float(np.mean(ppc_arr)) if ppc_arr is not None else None,
        "low_ppc_pct": (low_ppc_count / len(ppcs) * 100.0) if ppcs else None,
        "dx_mfp_median": float(np.median(ratio_arr)) if ratio_arr is not None else None,
        "dx_mfp_p95": float(np.percentile(ratio_arr, 95)) if ratio_arr is not None else None,
        "dx_mfp_max": float(np.max(ratio_arr)) if ratio_arr is not None else None,
        "under_resolved_pct": (under_count / len(ratios) * 100.0) if ratios else None,
        "severe_under_resolved_pct": (severe_count / len(ratios) * 100.0) if ratios else None,
        "under_resolved_cells": under_count,
        "hotspot_bounds": hotspot_bounds,
    }
