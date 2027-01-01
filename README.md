# SPARTA-Forge (SPARTA DSMC 2D/3D Config Builder)

A web-based pre- and post-processing tool for SPARTA DSMC, built with Next.js (App Router + Three.js/R3F + Recharts) and a Python FastAPI backend (`pymsis` NRLMSIS 2.1 + `trimesh`).

## Key Features
1. **Built-in 2D / 3D Default Geometry Presets**
   - Load standard DSMC shapes immediately without uploading files (2D: Circle, Rectangle, 15° Wedge, NACA 0012; 3D: Sphere, Cube, Cylinder, Cone, Re-entry Capsule) with live characteristic size scaling and `.surf` export.
2. **2D / 3D `.surf` Auto-Detection & Visualization**
   - 2D: Drag on the HTML5 canvas to define `create_box` and `Level 2+` refinement regions, with a split-ratio popover, $\lambda/3$ resolution check, and $y=0$ symmetry/axisymmetric line indicator.
   - 3D: React Three Fiber viewport with `TransformControls` (Translate/Scale) and `ISO / XY / XZ / YZ` orthographic camera presets.
3. **STL → SPARTA 3D `.surf` Conversion**
   - Upload ASCII/Binary `.stl` files, convert CAD units (`mm`, `cm`, `inch`, `m`) to meters (`m`), and download the generated `.surf` file.
4. **Geometry Validation & Transforms**
   - Surface normal visualization, 2D/3D watertight (open boundary/edge) detection, and `invert`, rotation, and scale options.
5. **Domain Boundaries (Box UI) & 2D Symmetry / Axisymmetric Modes**
   - Configure `X-`, `X+`, `Y-`, `Y+` (3D: `Z-`, `Z+`) boundary conditions (`o`, `r`, `p`, `s`, `a`) with automatic periodic pair synchronization.
   - Selecting 2D Axisymmetric (`a`) automatically locks `ymin = 0.0` and adds `global weight cell radius`.
6. **Wall Collision Models (`surf_collide`)**
   - Support for `diffuse`, `cll`, `specular`, and `vanish` models with wall temperature and accommodation coefficients.
7. **Atmosphere Models (NRLMSIS & US 1976) & Optimal `fnum` Estimation**
   - Unified Atmosphere panel supporting `pymsis` (NRLMSIS 2.1 / 2.0 / 00) and `ussa1976` (U.S. Standard Atmosphere 1976), with a `0–500 km` altitude slider (`0–1000 km` numeric input).
   - Real-time temperature, density, number density, mean molar mass, and species **Mole % / Mass %** readout with species filtering and mole-fraction renormalization.
   - Latitude/longitude, UTC time, and solar activity presets (Min/Mod/Max) for NRLMSIS models, plus three `fnum` modes (`global weight cell volume`, `uniform_finest`, `budget_limited`) with estimated particle count and RAM usage.
8. **`log.sparta` Convergence Dashboard**
   - Upload log files to plot `Np`, `Ncoll`, and other columns against `Step`, with steady-state estimation based on the coefficient of variation (CV%) over the final 20%.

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

## License & Disclaimer
This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

- **Disclaimer:** This is an unofficial, independent pre/post-processing tool and is not affiliated with or endorsed by Sandia National Laboratories (developers of SPARTA DSMC).
- **Acknowledgments:** Atmospheric properties are computed using [pymsis](https://github.com/SWxTREC/pymsis) (NRLMSIS 2.1/2.0/00) and [ussa1976](https://github.com/rayference/ussa1976) (U.S. Standard Atmosphere 1976), and 3D mesh processing uses [trimesh](https://github.com/mikedh/trimesh).
