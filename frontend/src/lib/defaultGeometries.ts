import { Dimension } from "./surfParser";

export type DefaultGeometryId =
  | "circle_2d"
  | "box_2d"
  | "wedge_2d"
  | "naca0012_2d"
  | "sphere_3d"
  | "cube_3d"
  | "cylinder_3d"
  | "cone_3d"
  | "capsule_3d";

export interface DefaultGeometryPreset {
  id: DefaultGeometryId;
  dim: Dimension;
  label: string;
  filename: string;
  description: string;
}

export const DEFAULT_GEOMETRIES: DefaultGeometryPreset[] = [
  { id: "circle_2d", dim: 2, label: "Circle (2D)", filename: "circle_2d.surf", description: "Diameter L (64 segs)" },
  { id: "box_2d", dim: 2, label: "Rectangle", filename: "box_2d.surf", description: "L × 0.5L box" },
  { id: "wedge_2d", dim: 2, label: "Wedge (15°)", filename: "wedge_2d.surf", description: "Length L, 15° half-angle" },
  { id: "naca0012_2d", dim: 2, label: "NACA 0012", filename: "naca0012_2d.surf", description: "Chord L symmetric airfoil" },
  { id: "sphere_3d", dim: 3, label: "Sphere", filename: "sphere_3d.surf", description: "Diameter L icosphere" },
  { id: "cube_3d", dim: 3, label: "Cube", filename: "cube_3d.surf", description: "Side length L" },
  { id: "cylinder_3d", dim: 3, label: "Cylinder", filename: "cylinder_3d.surf", description: "Diameter L, height L (Z)" },
  { id: "cone_3d", dim: 3, label: "Cone", filename: "cone_3d.surf", description: "Length L, base Ø0.8L" },
  { id: "capsule_3d", dim: 3, label: "Re-entry Capsule", filename: "capsule_3d.surf", description: "Diameter L blunt body" },
];

type Vec2 = [number, number];
type Vec3 = [number, number, number];
type Tri = [number, number, number];

function serializeSurf2D(comment: string, points: Vec2[]): string {
  const n = points.length;
  const lines: string[] = [
    `# ${comment}`,
    "",
    `${n} points`,
    `${n} lines`,
    "",
    "Points",
    "",
  ];
  for (let i = 0; i < n; i++) {
    lines.push(`${i + 1} ${points[i][0].toFixed(6)} ${points[i][1].toFixed(6)}`);
  }
  lines.push("", "Lines", "");
  for (let i = 0; i < n; i++) {
    const p1 = i + 1;
    const p2 = ((i + 1) % n) + 1;
    // SPARTA 2D outward normal = (0,0,1) x (p2-p1), i.e. the LEFT side of p1->p2.
    // Points are listed CCW, so each segment is written reversed to face the gas.
    lines.push(`${i + 1} ${p2} ${p1}`);
  }
  return lines.join("\n") + "\n";
}

function serializeSurf3D(comment: string, points: Vec3[], triangles: Tri[]): string {
  const lines: string[] = [
    `# ${comment}`,
    "",
    `${points.length} points`,
    `${triangles.length} triangles`,
    "",
    "Points",
    "",
  ];
  for (let i = 0; i < points.length; i++) {
    const [x, y, z] = points[i];
    lines.push(`${i + 1} ${x.toFixed(6)} ${y.toFixed(6)} ${z.toFixed(6)}`);
  }
  lines.push("", "Triangles", "");
  for (let i = 0; i < triangles.length; i++) {
    const [a, b, c] = triangles[i];
    lines.push(`${i + 1} ${a + 1} ${b + 1} ${c + 1}`);
  }
  return lines.join("\n") + "\n";
}

function makeCircle2D(L: number): string {
  const n = 64;
  const r = L / 2;
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    pts.push([r * Math.cos(theta), r * Math.sin(theta)]);
  }
  return serializeSurf2D(`SPARTA 2D default circle (diameter=${L} m)`, pts);
}

function makeBox2D(L: number): string {
  const hx = L / 2;
  const hy = (0.5 * L) / 2;
  // CCW points (serializeSurf2D reverses segments for SPARTA normals)
  const pts: Vec2[] = [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ];
  return serializeSurf2D(`SPARTA 2D default rectangle (${L} x ${0.5 * L} m)`, pts);
}

function makeWedge2D(L: number): string {
  const hx = L / 2;
  const halfH = L * Math.tan((15 * Math.PI) / 180);
  // Nose faces -X; CCW points (see serializeSurf2D)
  const pts: Vec2[] = [
    [-hx, 0],
    [hx, -halfH],
    [hx, halfH],
  ];
  return serializeSurf2D(`SPARTA 2D default 15-deg wedge (length=${L} m)`, pts);
}

function makeNaca0012(L: number): string {
  const t = 0.12;
  const n = 40;
  const yt = (u: number) =>
    5 *
    t *
    L *
    (0.2969 * Math.sqrt(u) -
      0.126 * u -
      0.3516 * u * u +
      0.2843 * u * u * u -
      0.1036 * u * u * u * u);

  // CCW: LE (-L/2, 0) -> lower surface (u: 0->1) -> TE (L/2, 0) -> upper surface (u: 1->0)
  const pts: Vec2[] = [[-L / 2, 0]];
  for (let k = 1; k < n; k++) {
    const u = 0.5 * (1 - Math.cos((Math.PI * k) / n));
    pts.push([u * L - L / 2, -yt(u)]);
  }
  pts.push([L / 2, 0]);
  for (let k = n - 1; k >= 1; k--) {
    const u = 0.5 * (1 - Math.cos((Math.PI * k) / n));
    pts.push([u * L - L / 2, yt(u)]);
  }
  return serializeSurf2D(`SPARTA 2D default NACA 0012 airfoil (chord=${L} m)`, pts);
}

function normalizeToRadius(v: Vec3, r: number): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [(v[0] / len) * r, (v[1] / len) * r, (v[2] / len) * r];
}

function makeSphere3D(L: number): string {
  const r = L / 2;
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawVerts: Vec3[] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];
  const verts: Vec3[] = rawVerts.map((v) => normalizeToRadius(v, r));

  const rawFaces: Tri[] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  // Ensure outward CCW winding
  let faces: Tri[] = rawFaces.map(([a, b, c]) => {
    const va = verts[a];
    const vb = verts[b];
    const vc = verts[c];
    const e1x = vb[0] - va[0], e1y = vb[1] - va[1], e1z = vb[2] - va[2];
    const e2x = vc[0] - va[0], e2y = vc[1] - va[1], e2z = vc[2] - va[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const mx = va[0] + vb[0] + vc[0];
    const my = va[1] + vb[1] + vc[1];
    const mz = va[2] + vb[2] + vc[2];
    return nx * mx + ny * my + nz * mz < 0 ? [a, c, b] : [a, b, c];
  });

  const depth = 3;
  for (let d = 0; d < depth; d++) {
    const midCache = new Map<string, number>();
    const getMid = (a: number, b: number): number => {
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const cached = midCache.get(key);
      if (cached !== undefined) return cached;
      const va = verts[a];
      const vb = verts[b];
      const idx = verts.length;
      verts.push(
        normalizeToRadius(
          [(va[0] + vb[0]) * 0.5, (va[1] + vb[1]) * 0.5, (va[2] + vb[2]) * 0.5],
          r
        )
      );
      midCache.set(key, idx);
      return idx;
    };

    const nextFaces: Tri[] = [];
    for (const [a, b, c] of faces) {
      const ab = getMid(a, b);
      const bc = getMid(b, c);
      const ca = getMid(c, a);
      nextFaces.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    faces = nextFaces;
  }

  return serializeSurf3D(`SPARTA 3D default icosphere (diameter=${L} m)`, verts, faces);
}

function makeCube3D(L: number): string {
  const h = L / 2;
  const verts: Vec3[] = [
    [-h, -h, -h],
    [h, -h, -h],
    [h, h, -h],
    [-h, h, -h],
    [-h, -h, h],
    [h, -h, h],
    [h, h, h],
    [-h, h, h],
  ];
  const faces: Tri[] = [
    // +Z
    [4, 5, 6],
    [4, 6, 7],
    // -Z
    [0, 2, 1],
    [0, 3, 2],
    // +X
    [1, 2, 6],
    [1, 6, 5],
    // -X
    [0, 4, 7],
    [0, 7, 3],
    // +Y
    [3, 7, 6],
    [3, 6, 2],
    // -Y
    [0, 1, 5],
    [0, 5, 4],
  ];
  return serializeSurf3D(`SPARTA 3D default cube (size=${L} m)`, verts, faces);
}

function makeCylinder3D(L: number): string {
  const r = L / 2;
  const hh = L / 2;
  const n = 32;
  const verts: Vec3[] = [
    [0, 0, -hh], // 0: bottom center
    [0, 0, hh],  // 1: top center
  ];
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    verts.push([r * Math.cos(theta), r * Math.sin(theta), -hh]);
  }
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    verts.push([r * Math.cos(theta), r * Math.sin(theta), hh]);
  }

  const faces: Tri[] = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const b0 = 2 + i;
    const b1 = 2 + next;
    const t0 = 2 + n + i;
    const t1 = 2 + n + next;
    faces.push([b0, b1, t1], [b0, t1, t0], [1, t0, t1], [0, b1, b0]);
  }
  return serializeSurf3D(`SPARTA 3D default cylinder (diameter=${L} m, height=${L} m)`, verts, faces);
}

function buildSurfaceOfRevolutionX(profile: Vec2[], nSeg = 36, comment = ""): string {
  const verts: Vec3[] = [];
  const ringStarts: number[] = [];

  for (let k = 0; k < profile.length; k++) {
    const [x, r] = profile[k];
    ringStarts.push(verts.length);
    if (k === 0 || k === profile.length - 1) {
      verts.push([x, 0, 0]);
    } else {
      for (let i = 0; i < nSeg; i++) {
        const theta = (2 * Math.PI * i) / nSeg;
        verts.push([x, r * Math.cos(theta), r * Math.sin(theta)]);
      }
    }
  }

  const faces: Tri[] = [];
  const lastRingIdx = profile.length - 1;

  // Nose fan (ring 0 -> ring 1)
  const noseIdx = ringStarts[0];
  const r1Start = ringStarts[1];
  for (let i = 0; i < nSeg; i++) {
    const next = (i + 1) % nSeg;
    faces.push([noseIdx, r1Start + next, r1Start + i]);
  }

  // Quad strips between interior rings
  for (let k = 1; k < lastRingIdx - 1; k++) {
    const aStart = ringStarts[k];
    const bStart = ringStarts[k + 1];
    for (let i = 0; i < nSeg; i++) {
      const next = (i + 1) % nSeg;
      const a0 = aStart + i;
      const a1 = aStart + next;
      const b0 = bStart + i;
      const b1 = bStart + next;
      faces.push([a0, b1, b0], [a0, a1, b1]);
    }
  }

  // Back cap fan (last interior ring -> back center)
  const backCenterIdx = ringStarts[lastRingIdx];
  const lastInteriorStart = ringStarts[lastRingIdx - 1];
  for (let i = 0; i < nSeg; i++) {
    const next = (i + 1) % nSeg;
    faces.push([backCenterIdx, lastInteriorStart + i, lastInteriorStart + next]);
  }

  return serializeSurf3D(comment, verts, faces);
}

function makeCone3D(L: number): string {
  const r = 0.4 * L;
  const profile: Vec2[] = [
    [-L / 2, 0],
    [L / 2, r],
    [L / 2, 0],
  ];
  return buildSurfaceOfRevolutionX(
    profile,
    32,
    `SPARTA 3D default cone (length=${L} m, base diameter=${0.8 * L} m)`
  );
}

function makeCapsule3D(L: number): string {
  const rMax = L / 2;
  const maxTheta = (32 * Math.PI) / 180;
  const rNose = rMax / Math.sin(maxTheta);
  const xNose = -0.35 * L;
  const shieldSteps = 6;

  const profile: Vec2[] = [[xNose, 0]];
  for (let j = 1; j <= shieldSteps; j++) {
    const theta = (maxTheta * j) / shieldSteps;
    profile.push([
      xNose + rNose * (1 - Math.cos(theta)),
      rNose * Math.sin(theta),
    ]);
  }
  profile.push([-0.1 * L, 0.96 * rMax]);
  profile.push([0.35 * L, 0.35 * rMax]);
  profile.push([0.35 * L, 0]);

  return buildSurfaceOfRevolutionX(
    profile,
    36,
    `SPARTA 3D default reentry capsule (diameter=${L} m)`
  );
}

export function generateDefaultSurf(id: DefaultGeometryId, sizeM = 1.0): string {
  const L = Math.max(Number.isFinite(sizeM) ? sizeM : 1.0, 1e-4);
  switch (id) {
    case "circle_2d":
      return makeCircle2D(L);
    case "box_2d":
      return makeBox2D(L);
    case "wedge_2d":
      return makeWedge2D(L);
    case "naca0012_2d":
      return makeNaca0012(L);
    case "sphere_3d":
      return makeSphere3D(L);
    case "cube_3d":
      return makeCube3D(L);
    case "cylinder_3d":
      return makeCylinder3D(L);
    case "cone_3d":
      return makeCone3D(L);
    case "capsule_3d":
      return makeCapsule3D(L);
  }
}
