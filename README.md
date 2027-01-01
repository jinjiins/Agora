# Agora

**Interactive Pre- & Post-Processing Studio for SPARTA DSMC**

Agora is a web-based workbench that takes the guesswork out of setting up and calibrating [SPARTA](https://sparta.github.io/) Direct Simulation Monte Carlo (DSMC) simulations. Instead of manually tuning grids, `fnum`, timestep, and iteration counts from scratch, Agora derives physically consistent defaults from your geometry, altitude, and flow conditions—and closes the loop by diagnosing your actual `log.sparta` and `flow.*.dat` outputs.

- **Client-Side & Zero Data Retention**: Your geometries (`.surf`), grid setups, and `in.sparta` scripts are processed locally in your browser—nothing is saved to a server or database. Optional backend calls (`.stl` conversion, NRLMSIS/US 1976, or server-side log parsing) run in memory only and discard data immediately after the response.

---

## Key Capabilities

### 1. Geometry & Surface Preparation (2D / 3D)
- **Built-in Canonical Presets**: Start immediately with 2D (`Circle`, `Rectangle`, `15° Wedge`, `NACA 0012`) or 3D (`Sphere`, `Cube`, `Cylinder`, `Cone`, `Re-entry Capsule`) geometries with live characteristic scaling and `.surf` export.
- **CAD Import (`.stl` → `.surf`)**: Upload ASCII or Binary `.stl` meshes, convert units (`mm`, `cm`, `inch`, `m`) to meters via `trimesh`, and export SPARTA-ready `.surf` files.
- **Geometry Validation & Transforms**: Inspect surface normals, detect open points/edges (watertight check), and apply `invert`, rotation, and scaling.

### 2. Physics-Aware Domain & Adaptive Grid Builder
- **Auto Domain Box (2D / 3D)**: Automatically sizes `create_box` around transformed geometries based on freestream speed ratio ($S = V_\infty / c_{\mathrm{mp}}$) and Knudsen/mean-free-path ($K_n, \lambda$) shock-broadening margins.
- **Multi-Level Grid Refinement**: Drag on the 2D canvas or adjust boxes in the 3D React Three Fiber viewport (`ISO / XY / XZ / YZ` presets + `TransformControls`), with live $\Delta x / (\lambda/3)$ resolution checks.
- **Boundaries & Wall Models**: Configure `o / r / p / s / a` boundaries (including 2D axisymmetric `y = 0` locking and `global weight cell radius`) and `diffuse`, `cll`, `specular`, or `vanish` surface collision models.

### 3. Atmosphere Modeling & Automatic Parameter Sizing
- **NRLMSIS & US 1976**: Compute temperature, density, number density, mean molar mass, and species **Mole % / Mass %** from `0–1000 km` using `pymsis` (NRLMSIS 2.1 / 2.0 / 00) or `ussa1976`, with species filtering and mole-fraction renormalization.
- **Optimal `fnum` & Memory Estimation**: Choose `global weight cell volume`, `uniform_finest`, or `budget_limited` modes with real-time particle count and RAM estimates.
- **Zero-Guesswork Run & Sampling Steps (`Auto | Manual`)**: Automatically computes `Transient Steps` (flow-through time & regime), `Sample Every` (cell-transit / collision decorrelation), `Sample Steps` (statistical scatter coupled with `fnum`), and `Stats Interval`, with `Manual` override and live diagnostics.

### 4. Closed-Loop Post-Run Feedback (`log.sparta` + `flow.*.dat`)
- **Convergence & Collision Diagnostics**: Upload `log.sparta` (alongside your active Tab 1 config or an uploaded `in.sparta`) to detect actual `Np`/`Ncoll` steady-state plateau steps, average PPC, and per-step collision rates.
- **Local Cell Inspection**: Optionally upload `flow.*.dat` to check cell-by-cell $\Delta x / \lambda_{\text{local}}$ in compressed shock layers and low-PPC wake regions.
- **1-Click Calibration**: Apply recommended `Transient / Sample / Stats` steps, `Target PPC` / `weight_volume` adjustments, or hotspot 2× refinement boxes directly back to Tab 1—plus copyable SPARTA `fix adapt` snippets.

---

## Getting Started

### 1. Backend (FastAPI)
```bash
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 2. Frontend (Next.js)
```bash
cd frontend
cp .env.local.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

---

## Support
If this tool helped your DSMC workflow, you can support its development here:

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-sjlee99-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/sjlee99)

## License & Disclaimer

- **Software License**: See the [LICENSE](LICENSE) file for the terms governing Agora's source code.
- **Third-Party Models & Acknowledgments**:
  - Atmospheric properties use [pymsis](https://github.com/SWxTREC/pymsis) (MIT wrapper; underlying **NRLMSIS 2.0/2.1** models are subject to U.S. Naval Research Laboratory academic/non-commercial license terms unless a commercial agreement is obtained from NRL) and [ussa1976](https://github.com/rayference/ussa1976) (MIT).
  - 3D mesh processing uses [trimesh](https://github.com/mikedh/trimesh).
- **Disclaimer**: Agora is an independent pre/post-processing tool and is not affiliated with or endorsed by Sandia National Laboratories (developers of SPARTA DSMC).
