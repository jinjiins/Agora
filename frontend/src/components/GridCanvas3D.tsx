"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  OrbitControls,
  TransformControls,
  Edges,
  Grid,
  Html,
  PerspectiveCamera,
  OrthographicCamera,
} from "@react-three/drei";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { SurfData, BoxRegion, SurfValidation, EmitFace } from "@/lib/surfParser";

type ViewPreset = "iso" | "xy" | "xz" | "yz";

interface Props {
  surfData: SurfData;
  domainBox: BoxRegion | null;
  refineRegions: BoxRegion[];
  selectedLevel: number | null;
  onSelectLevel: (lv: number | null) => void;
  onUpdateBox: (lv: number, next: BoxRegion) => void;
  nx: number;
  ny: number;
  nz: number;
  showGridLines: boolean;
  showNormals: boolean;
  invertNormal: boolean;
  validation: SurfValidation | null;
  emitFaces?: EmitFace[];
}

const COLORS = ["#2563eb", "#ea580c", "#16a34a", "#dc2626", "#9333ea"];

function CameraRig({
  preset,
  triggerCount,
  bounds,
  controlsRef,
}: {
  preset: ViewPreset;
  triggerCount: number;
  bounds: SurfData["bounds"];
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}) {
  const { camera, size } = useThree();

  useEffect(() => {
    const cx = (bounds.xmin + bounds.xmax) / 2;
    const cy = (bounds.ymin + bounds.ymax) / 2;
    const cz = (bounds.zmin + bounds.zmax) / 2;
    const dx = bounds.xmax - bounds.xmin;
    const dy = bounds.ymax - bounds.ymin;
    const dz = bounds.zmax - bounds.zmin;
    const diag = Math.max(Math.hypot(dx, dy, dz), 0.1);
    const dist = diag * 2.2;

    if (preset === "iso") {
      camera.up.set(0, 1, 0);
      camera.position.set(cx + dist * 0.7, cy + dist * 0.7, cz + dist * 0.7);
    } else if (preset === "xy") {
      camera.up.set(0, 1, 0);
      camera.position.set(cx, cy, cz + dist);
    } else if (preset === "xz") {
      camera.up.set(0, 0, -1);
      camera.position.set(cx, cy + dist, cz);
    } else if (preset === "yz") {
      camera.up.set(0, 1, 0);
      camera.position.set(cx + dist, cy, cz);
    }

    if (camera instanceof THREE.OrthographicCamera) {
      camera.zoom = Math.min(size.width, size.height) / (diag * 1.8);
    }

    camera.lookAt(cx, cy, cz);
    camera.updateProjectionMatrix();

    if (controlsRef.current) {
      controlsRef.current.target.set(cx, cy, cz);
      controlsRef.current.update();
    }
  }, [preset, triggerCount, bounds, camera, size.width, size.height, controlsRef]);

  return null;
}

function NormalArrows3D({
  transforms,
}: {
  transforms: { matrices: THREE.Matrix4[]; shaftLen: number; shaftRadius: number; headLen: number; headRadius: number };
}) {
  const shaftRef = useRef<THREE.InstancedMesh>(null);
  const headRef = useRef<THREE.InstancedMesh>(null);

  const { shaftGeo, headGeo } = useMemo(() => {
    const sGeo = new THREE.CylinderGeometry(
      transforms.shaftRadius,
      transforms.shaftRadius,
      transforms.shaftLen,
      8
    );
    sGeo.translate(0, transforms.shaftLen / 2, 0);

    const hGeo = new THREE.ConeGeometry(
      transforms.headRadius,
      transforms.headLen,
      10
    );
    hGeo.translate(0, transforms.shaftLen + transforms.headLen / 2, 0);

    return { shaftGeo: sGeo, headGeo: hGeo };
  }, [transforms.shaftLen, transforms.shaftRadius, transforms.headLen, transforms.headRadius]);

  useEffect(() => {
    return () => {
      shaftGeo.dispose();
      headGeo.dispose();
    };
  }, [shaftGeo, headGeo]);

  useEffect(() => {
    const sMesh = shaftRef.current;
    const hMesh = headRef.current;
    if (!sMesh || !hMesh) return;
    transforms.matrices.forEach((m, i) => {
      sMesh.setMatrixAt(i, m);
      hMesh.setMatrixAt(i, m);
    });
    sMesh.instanceMatrix.needsUpdate = true;
    hMesh.instanceMatrix.needsUpdate = true;
  }, [transforms.matrices]);

  const count = transforms.matrices.length;
  if (count === 0) return null;

  return (
    <group>
      <instancedMesh ref={shaftRef} args={[shaftGeo, undefined, count]}>
        <meshStandardMaterial color="#10b981" roughness={0.35} metalness={0.1} />
      </instancedMesh>
      <instancedMesh ref={headRef} args={[headGeo, undefined, count]}>
        <meshStandardMaterial color="#059669" roughness={0.3} metalness={0.1} />
      </instancedMesh>
    </group>
  );
}

function SurfMesh3D({
  surfData,
  showNormals,
  invertNormal,
  validation,
}: {
  surfData: SurfData;
  showNormals: boolean;
  invertNormal: boolean;
  validation: SurfValidation | null;
  emitFaces?: EmitFace[];
}) {
  const { meshGeo, arrowData, openEdgeGeo } = useMemo(() => {
    const positions: number[] = [];
    const b = surfData.bounds;
    const diag = Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin) || 1;
    const totalLen = diag * 0.12;
    const headLen = totalLen * 0.34;
    const shaftLen = totalLen - headLen;
    const shaftRadius = totalLen * 0.045;
    const headRadius = totalLen * 0.14;
    const maxNormals = 36;

    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const v3 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const n = new THREE.Vector3();

    const candidates: { center: THREE.Vector3; normal: THREE.Vector3 }[] = [];

    surfData.triangles.forEach(([p1, p2, p3]) => {
      const a = surfData.points[p1];
      const bPt = surfData.points[p2];
      const c = surfData.points[p3];
      if (!a || !bPt || !c) return;

      positions.push(...a, ...bPt, ...c);

      if (showNormals) {
        v1.set(...a); v2.set(...bPt); v3.set(...c);
        e1.subVectors(v2, v1);
        e2.subVectors(v3, v1);
        n.crossVectors(e1, e2);
        if (n.lengthSq() > 1e-18) {
          n.normalize();
          if (invertNormal) n.negate();
          const center = new THREE.Vector3(
            (a[0] + bPt[0] + c[0]) / 3,
            (a[1] + bPt[1] + c[1]) / 3,
            (a[2] + bPt[2] + c[2]) / 3
          );
          candidates.push({ center, normal: n.clone() });
        }
      }
    });

    const matrices: THREE.Matrix4[] = [];
    if (showNormals && candidates.length > 0) {
      let picked: typeof candidates;
      if (candidates.length <= maxNormals) {
        picked = candidates;
      } else {
        // Pre-subsample huge meshes so farthest-point sampling stays instant
        const poolStep = Math.max(1, Math.floor(candidates.length / 800));
        const pool = poolStep === 1 ? candidates : candidates.filter((_, i) => i % poolStep === 0);
        const minDistSq = new Float64Array(pool.length).fill(Infinity);
        picked = [];
        let nextIdx = 0;
        for (let k = 0; k < Math.min(maxNormals, pool.length); k++) {
          const chosen = pool[nextIdx];
          picked.push(chosen);
          let bestIdx = 0;
          let bestDist = -1;
          for (let i = 0; i < pool.length; i++) {
            const d = pool[i].center.distanceToSquared(chosen.center);
            if (d < minDistSq[i]) minDistSq[i] = d;
            if (minDistSq[i] > bestDist) {
              bestDist = minDistSq[i];
              bestIdx = i;
            }
          }
          nextIdx = bestIdx;
        }
      }

      const up = new THREE.Vector3(0, 1, 0);
      const q = new THREE.Quaternion();
      const s = new THREE.Vector3(1, 1, 1);
      for (const item of picked) {
        q.setFromUnitVectors(up, item.normal);
        matrices.push(new THREE.Matrix4().compose(item.center, q, s));
      }
    }

    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    mGeo.computeVertexNormals();

    const openPos: number[] = [];
    if (validation && validation.openEdges.length > 0) {
      validation.openEdges.forEach(([p1, p2]) => {
        const a = surfData.points[p1];
        const bPt = surfData.points[p2];
        if (a && bPt) openPos.push(...a, ...bPt);
      });
    }
    const oGeo = new THREE.BufferGeometry();
    oGeo.setAttribute("position", new THREE.Float32BufferAttribute(openPos, 3));

    return {
      meshGeo: mGeo,
      arrowData: { matrices, shaftLen, shaftRadius, headLen, headRadius },
      openEdgeGeo: oGeo,
    };
  }, [surfData, showNormals, invertNormal, validation]);

  useEffect(() => {
    return () => {
      meshGeo.dispose();
      openEdgeGeo.dispose();
    };
  }, [meshGeo, openEdgeGeo]);

  return (
    <group>
      <mesh geometry={meshGeo}>
        <meshStandardMaterial color="#94a3b8" side={THREE.DoubleSide} flatShading />
      </mesh>
      {showNormals && <NormalArrows3D transforms={arrowData} />}
      {validation && validation.openEdges.length > 0 && (
        <lineSegments geometry={openEdgeGeo}>
          <lineBasicMaterial color="#dc2626" />
        </lineSegments>
      )}
    </group>
  );
}

function EditableBox3D({
  box,
  color,
  isSelected,
  gizmoMode,
  onSelect,
  onChange,
}: {
  box: BoxRegion;
  color: string;
  isSelected: boolean;
  gizmoMode: "translate" | "scale";
  onSelect: () => void;
  onChange: (next: BoxRegion) => void;
}) {
  const meshRef = useRef<THREE.Mesh>(null);
  const cx = (box.xmin + box.xmax) / 2;
  const cy = (box.ymin + box.ymax) / 2;
  const cz = (box.zmin + box.zmax) / 2;
  const sx = Math.max(box.xmax - box.xmin, 1e-4);
  const sy = Math.max(box.ymax - box.ymin, 1e-4);
  const sz = Math.max(box.zmax - box.zmin, 1e-4);

  const handleObjectChange = () => {
    const m = meshRef.current;
    if (!m) return;
    const halfX = (sx * Math.abs(m.scale.x)) / 2;
    const halfY = (sy * Math.abs(m.scale.y)) / 2;
    const halfZ = (sz * Math.abs(m.scale.z)) / 2;
    onChange({
      ...box,
      xmin: m.position.x - halfX,
      xmax: m.position.x + halfX,
      ymin: m.position.y - halfY,
      ymax: m.position.y + halfY,
      zmin: m.position.z - halfZ,
      zmax: m.position.z + halfZ,
    });
    m.scale.set(1, 1, 1);
  };

  const meshEl = (
    <mesh
      ref={meshRef}
      position={[cx, cy, cz]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      <boxGeometry args={[sx, sy, sz]} />
      <meshBasicMaterial
        color={color}
        transparent
        opacity={box.level === 1 ? 0.04 : 0.14}
        depthWrite={false}
      />
      <Edges color={color} />
    </mesh>
  );

  return isSelected ? (
    <TransformControls mode={gizmoMode} onMouseUp={handleObjectChange}>
      {meshEl}
    </TransformControls>
  ) : (
    meshEl
  );
}

function buildFaceGridGeometries(
  xmin: number,
  xmax: number,
  ymin: number,
  ymax: number,
  zmin: number,
  zmax: number,
  nx: number,
  ny: number,
  nz: number,
  strideX: number,
  strideY: number,
  strideZ: number
) {
  const dx = (xmax - xmin) / Math.max(1, nx);
  const dy = (ymax - ymin) / Math.max(1, ny);
  const dz = (zmax - zmin) / Math.max(1, nz);

  const majorStep = (n: number, stride: number) => {
    if (stride > 1) return stride * 5;
    if (n >= 20) return 5;
    if (n >= 10) return 2;
    return 0; // no major differentiation for very small counts
  };
  const majX = majorStep(nx, strideX);
  const majY = majorStep(ny, strideY);
  const majZ = majorStep(nz, strideZ);

  const makeGeo = (verts: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    return g;
  };

  const makeXFace = (x: number) => {
    const minor: number[] = [];
    const major: number[] = [];
    for (let j = strideY; j < ny; j += strideY) {
      const y = ymin + j * dy;
      const target = majY > 0 && j % majY === 0 ? major : minor;
      target.push(x, y, zmin, x, y, zmax);
    }
    for (let k = strideZ; k < nz; k += strideZ) {
      const z = zmin + k * dz;
      const target = majZ > 0 && k % majZ === 0 ? major : minor;
      target.push(x, ymin, z, x, ymax, z);
    }
    return { minor: makeGeo(minor), major: makeGeo(major) };
  };

  const makeYFace = (y: number) => {
    const minor: number[] = [];
    const major: number[] = [];
    for (let i = strideX; i < nx; i += strideX) {
      const x = xmin + i * dx;
      const target = majX > 0 && i % majX === 0 ? major : minor;
      target.push(x, y, zmin, x, y, zmax);
    }
    for (let k = strideZ; k < nz; k += strideZ) {
      const z = zmin + k * dz;
      const target = majZ > 0 && k % majZ === 0 ? major : minor;
      target.push(xmin, y, z, xmax, y, z);
    }
    return { minor: makeGeo(minor), major: makeGeo(major) };
  };

  const makeZFace = (z: number) => {
    const minor: number[] = [];
    const major: number[] = [];
    for (let i = strideX; i < nx; i += strideX) {
      const x = xmin + i * dx;
      const target = majX > 0 && i % majX === 0 ? major : minor;
      target.push(x, ymin, z, x, ymax, z);
    }
    for (let j = strideY; j < ny; j += strideY) {
      const y = ymin + j * dy;
      const target = majY > 0 && j % majY === 0 ? major : minor;
      target.push(xmin, y, z, xmax, y, z);
    }
    return { minor: makeGeo(minor), major: makeGeo(major) };
  };

  return {
    xLo: makeXFace(xmin),
    xHi: makeXFace(xmax),
    yLo: makeYFace(ymin),
    yHi: makeYFace(ymax),
    zLo: makeZFace(zmin),
    zHi: makeZFace(zmax),
  };
}

function DomainGrid3D({
  box,
  nx,
  ny,
  nz,
  strideX,
  strideY,
  strideZ,
}: {
  box: BoxRegion;
  nx: number;
  ny: number;
  nz: number;
  strideX: number;
  strideY: number;
  strideZ: number;
}) {
  const { xmin, xmax, ymin, ymax, zmin, zmax } = box;
  const cx = (xmin + xmax) / 2;
  const cy = (ymin + ymax) / 2;
  const cz = (zmin + zmax) / 2;

  const xLoRef = useRef<THREE.Group>(null);
  const xHiRef = useRef<THREE.Group>(null);
  const yLoRef = useRef<THREE.Group>(null);
  const yHiRef = useRef<THREE.Group>(null);
  const zLoRef = useRef<THREE.Group>(null);
  const zHiRef = useRef<THREE.Group>(null);

  const faces = useMemo(
    () =>
      buildFaceGridGeometries(
        xmin,
        xmax,
        ymin,
        ymax,
        zmin,
        zmax,
        nx,
        ny,
        nz,
        strideX,
        strideY,
        strideZ
      ),
    [xmin, xmax, ymin, ymax, zmin, zmax, nx, ny, nz, strideX, strideY, strideZ]
  );

  const axisGeos = useMemo(() => {
    const mk = (a: [number, number, number], b: [number, number, number]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute([...a, ...b], 3));
      return g;
    };
    return {
      x: mk([xmin, ymin, zmin], [xmax, ymin, zmin]),
      y: mk([xmin, ymin, zmin], [xmin, ymax, zmin]),
      z: mk([xmin, ymin, zmin], [xmin, ymin, zmax]),
    };
  }, [xmin, xmax, ymin, ymax, zmin, zmax]);

  useEffect(() => {
    return () => {
      Object.values(faces).forEach((f) => {
        f.minor.dispose();
        f.major.dispose();
      });
    };
  }, [faces]);

  useEffect(() => {
    return () => {
      axisGeos.x.dispose();
      axisGeos.y.dispose();
      axisGeos.z.dispose();
    };
  }, [axisGeos]);

  // Always show the 3 back faces relative to the active camera so the interior
  // stays unobstructed from any orbit angle or orthographic preset (XY/XZ/YZ).
  useFrame(({ camera }) => {
    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    if (xLoRef.current && xHiRef.current) {
      const showLo = camX >= cx;
      xLoRef.current.visible = showLo;
      xHiRef.current.visible = !showLo;
    }
    if (yLoRef.current && yHiRef.current) {
      const showLo = camY >= cy;
      yLoRef.current.visible = showLo;
      yHiRef.current.visible = !showLo;
    }
    if (zLoRef.current && zHiRef.current) {
      const showLo = camZ >= cz;
      zLoRef.current.visible = showLo;
      zHiRef.current.visible = !showLo;
    }
  });

  const renderFace = (
    ref: React.RefObject<THREE.Group>,
    geo: { minor: THREE.BufferGeometry; major: THREE.BufferGeometry },
    initialVisible: boolean
  ) => (
    <group ref={ref} visible={initialVisible}>
      <lineSegments geometry={geo.minor} raycast={() => null} renderOrder={1}>
        <lineBasicMaterial color="#64748b" transparent opacity={0.4} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geo.major} raycast={() => null} renderOrder={2}>
        <lineBasicMaterial color="#1e293b" transparent opacity={0.65} depthWrite={false} />
      </lineSegments>
    </group>
  );

  const labelStyle: React.CSSProperties = {
    pointerEvents: "none",
    userSelect: "none",
    whiteSpace: "nowrap",
  };

  return (
    <group>
      {renderFace(xLoRef, faces.xLo, true)}
      {renderFace(xHiRef, faces.xHi, false)}
      {renderFace(yLoRef, faces.yLo, true)}
      {renderFace(yHiRef, faces.yHi, false)}
      {renderFace(zLoRef, faces.zLo, true)}
      {renderFace(zHiRef, faces.zHi, false)}

      {/* Color-coded origin edges for X (red), Y (green), Z (blue) */}
      <lineSegments geometry={axisGeos.x} raycast={() => null} renderOrder={3}>
        <lineBasicMaterial color="#dc2626" depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={axisGeos.y} raycast={() => null} renderOrder={3}>
        <lineBasicMaterial color="#16a34a" depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={axisGeos.z} raycast={() => null} renderOrder={3}>
        <lineBasicMaterial color="#2563eb" depthWrite={false} />
      </lineSegments>

      {/* Edge division count labels */}
      <Html position={[cx, ymin, zmin]} center style={labelStyle}>
        <div className="rounded border border-red-300 bg-white/90 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-red-700 shadow-sm">
          Nx={nx}
          {strideX > 1 ? ` (×${strideX})` : ""}
        </div>
      </Html>
      <Html position={[xmin, cy, zmin]} center style={labelStyle}>
        <div className="rounded border border-green-300 bg-white/90 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-green-700 shadow-sm">
          Ny={ny}
          {strideY > 1 ? ` (×${strideY})` : ""}
        </div>
      </Html>
      <Html position={[xmin, ymin, cz]} center style={labelStyle}>
        <div className="rounded border border-blue-300 bg-white/90 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-blue-700 shadow-sm">
          Nz={nz}
          {strideZ > 1 ? ` (×${strideZ})` : ""}
        </div>
      </Html>
    </group>
  );
}

function EmitFaces3D({
  box,
  emitFaces,
}: {
  box: BoxRegion;
  emitFaces: EmitFace[];
}) {
  const cx = (box.xmin + box.xmax) / 2;
  const cy = (box.ymin + box.ymax) / 2;
  const cz = (box.zmin + box.zmax) / 2;
  const sx = Math.max(box.xmax - box.xmin, 1e-4);
  const sy = Math.max(box.ymax - box.ymin, 1e-4);
  const sz = Math.max(box.zmax - box.zmin, 1e-4);
  const diag = Math.max(Math.hypot(sx, sy, sz), 0.1);
  const shaftLen = diag * 0.12;
  const headLen = diag * 0.045;
  const headRad = diag * 0.018;

  const faceConfigs: Record<
    EmitFace,
    {
      pos: [number, number, number];
      rot: [number, number, number];
      planeSize: [number, number];
      inward: [number, number, number];
      label: string;
    }
  > = {
    xlo: {
      pos: [box.xmin, cy, cz],
      rot: [0, Math.PI / 2, 0],
      planeSize: [sz, sy],
      inward: [1, 0, 0],
      label: "emit X-",
    },
    xhi: {
      pos: [box.xmax, cy, cz],
      rot: [0, -Math.PI / 2, 0],
      planeSize: [sz, sy],
      inward: [-1, 0, 0],
      label: "emit X+",
    },
    ylo: {
      pos: [cx, box.ymin, cz],
      rot: [-Math.PI / 2, 0, 0],
      planeSize: [sx, sz],
      inward: [0, 1, 0],
      label: "emit Y-",
    },
    yhi: {
      pos: [cx, box.ymax, cz],
      rot: [Math.PI / 2, 0, 0],
      planeSize: [sx, sz],
      inward: [0, -1, 0],
      label: "emit Y+",
    },
    zlo: {
      pos: [cx, cy, box.zmin],
      rot: [0, 0, 0],
      planeSize: [sx, sy],
      inward: [0, 0, 1],
      label: "emit Z-",
    },
    zhi: {
      pos: [cx, cy, box.zmax],
      rot: [0, Math.PI, 0],
      planeSize: [sx, sy],
      inward: [0, 0, -1],
      label: "emit Z+",
    },
  };

  return (
    <group>
      {emitFaces.map((face) => {
        const cfg = faceConfigs[face];
        const dir = new THREE.Vector3(...cfg.inward);
        const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        const arrowPos = new THREE.Vector3(...cfg.pos).addScaledVector(dir, shaftLen / 2);
        const headPos = new THREE.Vector3(...cfg.pos).addScaledVector(dir, shaftLen + headLen / 2);
        const labelPos = new THREE.Vector3(...cfg.pos).addScaledVector(dir, -headLen * 0.9);

        return (
          <group key={face}>
            <mesh position={cfg.pos} rotation={cfg.rot}>
              <planeGeometry args={cfg.planeSize} />
              <meshBasicMaterial color="#059669" transparent opacity={0.14} side={THREE.DoubleSide} depthWrite={false} />
              <Edges color="#059669" />
            </mesh>
            <mesh position={arrowPos} quaternion={quat}>
              <cylinderGeometry args={[headRad * 0.3, headRad * 0.3, shaftLen, 8]} />
              <meshBasicMaterial color="#059669" />
            </mesh>
            <mesh position={headPos} quaternion={quat}>
              <coneGeometry args={[headRad, headLen, 12]} />
              <meshBasicMaterial color="#059669" />
            </mesh>
            <Html position={labelPos} center style={{ pointerEvents: "none" }}>
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold whitespace-nowrap shadow">
                {cfg.label}
              </span>
            </Html>
          </group>
        );
      })}
    </group>
  );
}

export default function GridCanvas3D(props: Props) {
  const [gizmoMode, setGizmoMode] = useState<"translate" | "scale">("translate");
  const [viewPreset, setViewPreset] = useState<ViewPreset>("iso");
  const [presetTick, setPresetTick] = useState(0);
  const controlsRef = useRef<OrbitControlsImpl | null>(null);

  const safeNx = Math.max(1, Math.round(props.nx));
  const safeNy = Math.max(1, Math.round(props.ny));
  const safeNz = Math.max(1, Math.round(props.nz));
  // Per-axis stride guarantees every axis stays visible even when one axis has a much larger N
  const strideX = Math.max(1, Math.ceil(safeNx / 40));
  const strideY = Math.max(1, Math.ceil(safeNy / 40));
  const strideZ = Math.max(1, Math.ceil(safeNz / 40));
  const hasSubsampling = strideX > 1 || strideY > 1 || strideZ > 1;

  const formatSpacing = (len: number, n: number) => {
    const d = len / Math.max(1, n);
    if (d === 0) return "0";
    if (d >= 0.01) return d.toFixed(3);
    return d.toExponential(2);
  };

  const selectPreset = (p: ViewPreset) => {
    setViewPreset(p);
    setPresetTick((t) => t + 1);
  };

  return (
    <div className="relative w-full h-full border-0 bg-slate-50 overflow-hidden">
      <div className="absolute top-2 left-2 z-10 flex gap-1 bg-white/90 p-1 rounded border text-xs shadow-sm">
        <button
          onClick={() => setGizmoMode("translate")}
          className={`px-2 py-1 rounded ${gizmoMode === "translate" ? "bg-blue-600 text-white" : "bg-gray-100"}`}
        >
          Translate
        </button>
        <button
          onClick={() => setGizmoMode("scale")}
          className={`px-2 py-1 rounded ${gizmoMode === "scale" ? "bg-blue-600 text-white" : "bg-gray-100"}`}
        >
          Scale
        </button>
      </div>

      <div className="absolute top-2 right-2 z-10 flex gap-1 bg-white/90 p-1 rounded border text-xs shadow-sm">
        {(
          [
            ["iso", "ISO (3D)"],
            ["xy", "XY"],
            ["xz", "XZ"],
            ["yz", "YZ"],
          ] as [ViewPreset, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => selectPreset(key)}
            className={`px-2 py-1 rounded font-medium ${
              viewPreset === key
                ? "bg-slate-800 text-white"
                : "bg-gray-100 hover:bg-gray-200 text-gray-700"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {props.domainBox && props.showGridLines && (
        <div className="pointer-events-none absolute bottom-2 left-2 z-10 rounded border bg-white/95 px-2.5 py-1.5 text-[11px] font-mono text-slate-700 shadow-sm leading-tight">
          <div className="font-semibold text-slate-900">
            Grid:{" "}
            <span className="text-red-700">{safeNx}</span> ×{" "}
            <span className="text-green-700">{safeNy}</span> ×{" "}
            <span className="text-blue-700">{safeNz}</span>
            {hasSubsampling && (
              <span className="ml-1.5 font-normal text-slate-500">
                (1 line = {strideX}/{strideY}/{strideZ} cells)
              </span>
            )}
          </div>
          <div className="text-[10px] text-slate-600 mt-0.5">
            Δx {formatSpacing(props.domainBox.xmax - props.domainBox.xmin, safeNx)}m ·{" "}
            Δy {formatSpacing(props.domainBox.ymax - props.domainBox.ymin, safeNy)}m ·{" "}
            Δz {formatSpacing(props.domainBox.zmax - props.domainBox.zmin, safeNz)}m
          </div>
        </div>
      )}

      <Canvas onPointerMissed={() => props.onSelectLevel(null)}>
        <PerspectiveCamera makeDefault={viewPreset === "iso"} fov={45} near={1e-4} far={1e5} />
        <OrthographicCamera makeDefault={viewPreset !== "iso"} near={-1e4} far={1e5} />

        <CameraRig
          preset={viewPreset}
          triggerCount={presetTick}
          bounds={props.surfData.bounds}
          controlsRef={controlsRef}
        />

        <ambientLight intensity={0.7} />
        <directionalLight position={[5, 10, 7]} intensity={0.9} />
        <Grid
          infiniteGrid
          fadeDistance={20}
          cellSize={0.5}
          sectionSize={2}
          cellColor={props.domainBox && props.showGridLines ? "#e2e8f0" : "#9ca3af"}
          sectionColor={props.domainBox && props.showGridLines ? "#cbd5e1" : "#6b7280"}
        />

        <SurfMesh3D
          surfData={props.surfData}
          showNormals={props.showNormals}
          invertNormal={props.invertNormal}
          validation={props.validation}
        />

        {props.domainBox && props.showGridLines && (
          <DomainGrid3D
            box={props.domainBox}
            nx={safeNx}
            ny={safeNy}
            nz={safeNz}
            strideX={strideX}
            strideY={strideY}
            strideZ={strideZ}
          />
        )}

        {props.domainBox && (
          <EditableBox3D
            box={props.domainBox}
            color="#000000"
            isSelected={props.selectedLevel === 1}
            gizmoMode={gizmoMode}
            onSelect={() => props.onSelectLevel(1)}
            onChange={(next) => props.onUpdateBox(1, next)}
          />
        )}

        {props.domainBox && props.emitFaces && props.emitFaces.length > 0 && (
          <EmitFaces3D box={props.domainBox} emitFaces={props.emitFaces} />
        )}

        {props.refineRegions.map((r, idx) => (
          <EditableBox3D
            key={r.level}
            box={r}
            color={COLORS[idx % COLORS.length]}
            isSelected={props.selectedLevel === r.level}
            gizmoMode={gizmoMode}
            onSelect={() => props.onSelectLevel(r.level)}
            onChange={(next) => props.onUpdateBox(r.level, next)}
          />
        ))}

        <OrbitControls ref={controlsRef} makeDefault />
      </Canvas>
    </div>
  );
}
