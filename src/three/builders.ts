// three.js 几何构建器：地形网格、丘块着色面、田埂断面扫掠（含水渠缺口与切口）、
// 渠槽/水面、水源点与跌水结构。所有坐标均为世界坐标（对象位于原点、无变换）。
import * as THREE from 'three';
import type { CanalData, CrossingInfo, RidgeData, Vec2 } from '../core/types';
import { TerrainModel } from '../core/terrain';
import { BlockLabelGrid } from '../core/partition';
import { denseCenterline } from '../core/curve';
import { cumulativeLengths } from '../core/geometry';
import { ensureBVH } from './bvhPatch';

const UP = new THREE.Vector3(0, 1, 0);

/* ---------------- 地形 ---------------- */

export function createTerrainGeometry(terrain: TerrainModel): THREE.BufferGeometry {
  const { seg, step, half } = terrain;
  const n = seg + 1;
  const positions = new Float32Array(n * n * 3);
  const colors = new Float32Array(n * n * 3);
  const cGrass = new THREE.Color(0x7c9a58);
  const cEarth = new THREE.Color(0x8a6f4d);
  const cHigh = new THREE.Color(0x9aa86a);
  const tmp = new THREE.Color();

  for (let j = 0; j < n; j++) {
    const z = -half + j * step;
    for (let i = 0; i < n; i++) {
      const x = -half + i * step;
      const y = terrain.nodeHeight(i, j);
      const k = (j * n + i) * 3;
      positions[k] = x;
      positions[k + 1] = y;
      positions[k + 2] = z;
      // 高程 + 微噪声决定地表底色
      const t = THREE.MathUtils.clamp((y + 7) / 12, 0, 1);
      tmp.copy(cEarth).lerp(cGrass, 0.35 + t * 0.5);
      if (y > 2.5) tmp.lerp(cHigh, Math.min(0.5, (y - 2.5) / 4));
      const noise = 0.92 + 0.08 * Math.sin(x * 0.31) * Math.sin(z * 0.27);
      colors[k] = tmp.r * noise;
      colors[k + 1] = tmp.g * noise;
      colors[k + 2] = tmp.b * noise;
    }
  }
  const indices: number[] = [];
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/* ---------------- 丘块着色面（每格一个四边形，颜色按丘块） ---------------- */

export const BLOCK_LIFT = 0.09;

export function createBlockSurfaceGeometry(grid: BlockLabelGrid, terrain: TerrainModel): THREE.BufferGeometry {
  const { res, cell } = grid;
  const cellCount = res * res;
  const positions = new Float32Array(cellCount * 4 * 3);
  const colors = new Float32Array(cellCount * 4 * 3);
  const indices = new Uint32Array(cellCount * 6);
  const half = terrain.half;

  let v = 0;
  let ii = 0;
  for (let iz = 0; iz < res; iz++) {
    for (let ix = 0; ix < res; ix++) {
      const x0 = -half + ix * cell;
      const x1 = x0 + cell;
      const z0 = -half + iz * cell;
      const z1 = z0 + cell;
      const corners: Array<[number, number]> = [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ];
      for (const [x, z] of corners) {
        const y = terrain.heightAt(x, z) + BLOCK_LIFT;
        positions[v * 3] = x;
        positions[v * 3 + 1] = y;
        positions[v * 3 + 2] = z;
        colors[v * 3] = 1;
        colors[v * 3 + 1] = 1;
        colors[v * 3 + 2] = 1;
        v++;
      }
      const base = (iz * res + ix) * 4;
      indices[ii++] = base;
      indices[ii++] = base + 2;
      indices[ii++] = base + 1;
      indices[ii++] = base;
      indices[ii++] = base + 3;
      indices[ii++] = base + 2;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  return geo;
}

/** 根据分区/选中/覆盖状态重写丘块面颜色 */
export function paintBlockColors(
  geo: THREE.BufferGeometry,
  grid: BlockLabelGrid,
  coverage: Set<number> | null,
  selectedBlock: number,
  showCoverage: boolean,
): void {
  const colorAttr = geo.getAttribute('color') as THREE.BufferAttribute;
  const arr = colorAttr.array as Float32Array;
  const { res } = grid;
  const baseColors = grid.blocks.map((b) => new THREE.Color(b.color));
  const cBarrier = new THREE.Color(0x745c3e);
  const cCover = new THREE.Color(0x2f8fe0);
  const cSelect = new THREE.Color(0xffc93c);
  const tmp = new THREE.Color();

  for (let k = 0; k < res * res; k++) {
    const label = grid.labels[k];
    if (label >= 0 && label < baseColors.length) {
      tmp.copy(baseColors[label]);
      if (showCoverage && coverage && coverage.has(label)) {
        tmp.lerp(cCover, selectedBlock === label ? 0.25 : 0.42);
      }
      if (selectedBlock === label) {
        tmp.lerp(cSelect, 0.5);
      }
    } else {
      tmp.copy(cBarrier);
    }
    for (let vx = 0; vx < 4; vx++) {
      const vi = (k * 4 + vx) * 3;
      arr[vi] = tmp.r;
      arr[vi + 1] = tmp.g;
      arr[vi + 2] = tmp.b;
    }
  }
  colorAttr.needsUpdate = true;
}

/* ---------------- 田埂扫掠体（梯形断面 + 埂坡 + 缺口 + 切口盖面） ---------------- */

const PROFILE_D = 9; // 断面采样点数（左右趾点→埂坡→埂顶）

function ridgeProfilePoints(
  ridge: RidgeData,
  terrain: TerrainModel,
  cx: number,
  cz: number,
  nx: number,
  nz: number,
): THREE.Vector3[] {
  const w = ridge.width;
  const h = ridge.height;
  const run = h * ridge.bermRatio;
  const crestHalf = w / 2;
  const D = crestHalf + run;
  const ds = [
    -D,
    -crestHalf - run * 0.66,
    -crestHalf - run * 0.33,
    -crestHalf,
    0,
    crestHalf,
    crestHalf + run * 0.33,
    crestHalf + run * 0.66,
    D,
  ];
  const pts: THREE.Vector3[] = [];
  for (const d of ds) {
    const x = cx + nx * d;
    const z = cz + nz * d;
    const ground = terrain.heightAt(x, z);
    const ad = Math.abs(d);
    let rel: number;
    if (ad <= crestHalf + 1e-6) {
      rel = h;
      if (ad < crestHalf) rel += 0.05 * (1 - ad / (crestHalf || 1)); // 埂顶微拱
    } else if (ad >= D - 1e-6) {
      rel = 0;
    } else {
      rel = h * (1 - (ad - crestHalf) / (run || 1e-6));
    }
    pts.push(new THREE.Vector3(x, ground + rel, z));
  }
  return pts;
}

function inAnyGap(s: number, gaps: RidgeData['gaps']): boolean {
  for (const g of gaps) {
    if (s >= g.s - g.half - 1e-4 && s <= g.s + g.half + 1e-4) return true;
  }
  return false;
}

export function buildRidgeGeometry(
  ridge: RidgeData,
  terrain: TerrainModel,
  dense?: Vec2[],
): THREE.BufferGeometry {
  const line = dense ?? denseCenterline(ridge.points, 1.1);
  const cum = cumulativeLengths(line);
  const positions: number[] = [];
  const indices: number[] = [];

  const ringAt = (k: number): THREE.Vector3[] => {
    const p = line[k];
    let tx: number;
    let tz: number;
    if (k === 0) {
      tx = line[1].x - p.x;
      tz = line[1].z - p.z;
    } else if (k === line.length - 1) {
      tx = p.x - line[k - 1].x;
      tz = p.z - line[k - 1].z;
    } else {
      tx = line[k + 1].x - line[k - 1].x;
      tz = line[k + 1].z - line[k - 1].z;
    }
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    const nx = -tz;
    const nz = tx;
    return ridgeProfilePoints(ridge, terrain, p.x, p.z, nx, nz);
  };

  const addCap = (ring: THREE.Vector3[]) => {
    const base = positions.length / 3;
    for (const p of ring) positions.push(p.x, p.y, p.z);
    // 扇形三角化断面多边形（P0 为左趾点）
    for (let j = 1; j < ring.length - 1; j++) {
      indices.push(base, base + j, base + j + 1);
    }
  };

  // 按缺口切出连续站点段
  const runs: Array<[number, number]> = [];
  let runStart = -1;
  for (let k = 0; k < line.length; k++) {
    const gapped = inAnyGap(cum[k], ridge.gaps);
    if (!gapped) {
      if (runStart < 0) runStart = k;
    } else {
      if (runStart >= 0) {
        runs.push([runStart, k - 1]);
        runStart = -1;
      }
    }
  }
  if (runStart >= 0) runs.push([runStart, line.length - 1]);

  for (const [a, b] of runs) {
    if (b - a < 1) {
      // 单站段也要盖面
      addCap(ringAt(a));
      continue;
    }
    const ringBase = positions.length / 3;
    for (let k = a; k <= b; k++) {
      const ring = ringAt(k);
      for (const p of ring) positions.push(p.x, p.y, p.z);
    }
    const ringCount = b - a + 1;
    // 表皮四边形
    for (let k = 0; k < ringCount - 1; k++) {
      for (let j = 0; j < PROFILE_D - 1; j++) {
        const r0 = ringBase + k * PROFILE_D + j;
        const r1 = r0 + 1;
        const r2 = ringBase + (k + 1) * PROFILE_D + j;
        const r3 = r2 + 1;
        indices.push(r0, r2, r1, r1, r2, r3);
      }
    }
    // 段两端盖面：缺口切口或田埂端点
    addCap(ringAt(a));
    const capBaseEnd = positions.length / 3;
    const endRing = ringAt(b);
    for (const p of endRing) positions.push(p.x, p.y, p.z);
    for (let j = 1; j < endRing.length - 1; j++) {
      indices.push(capBaseEnd, capBaseEnd + j + 1, capBaseEnd + j);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureBVH(geo);
  return geo;
}

/* ---------------- 水渠 ---------------- */

export interface CanalView {
  group: THREE.Group;
  waterMaterials: THREE.MeshStandardMaterial[];
}

const STATUS_COLORS: Record<string, number> = {
  ok: 0x2f7fd0,
  adverse: 0xff3b30,
  steep: 0xff9f1c,
};

/** 构建渠槽（梯形断面扫掠）+ 每段水面（按坡度状态着色） */
export function buildCanalView(
  canal: CanalData,
  reports: Array<{ index: number; status: string }>,
): CanalView {
  const group = new THREE.Group();
  const waterMaterials: THREE.MeshStandardMaterial[] = [];
  const bankMat = new THREE.MeshStandardMaterial({ color: 0x9c917c, roughness: 0.95, metalness: 0 });

  const pts = canal.points;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const status = reports[i]?.status ?? 'ok';

    // 渠槽断面（相对渠线高程 y）：外趾埋入、埂顶、内缘、渠底
    const profile: Array<[number, number]> = [
      [-0.8, -0.2],
      [-0.46, 0.34],
      [-0.22, 0.07],
      [0.22, 0.07],
      [0.46, 0.34],
      [0.8, -0.2],
    ];
    const positions: number[] = [];
    for (const p of [a, b]) {
      for (const [d, dy] of profile) {
        positions.push(p.x + nx * d, p.y + dy, p.z + nz * d);
      }
    }
    const m = profile.length;
    const idx: number[] = [];
    for (let j = 0; j < m - 1; j++) {
      const r0 = j;
      const r1 = j + 1;
      const r2 = m + j;
      const r3 = m + j + 1;
      idx.push(r0, r2, r1, r1, r2, r3);
    }
    // 两端盖面
    for (const ringBase of [0, m]) {
      for (let j = 1; j < m - 1; j++) {
        if (ringBase === 0) idx.push(ringBase, ringBase + j, ringBase + j + 1);
        else idx.push(ringBase, ringBase + j + 1, ringBase + j);
      }
    }
    const bedGeo = new THREE.BufferGeometry();
    bedGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    bedGeo.setIndex(idx);
    bedGeo.computeVertexNormals();
    const bed = new THREE.Mesh(bedGeo, bankMat);
    bed.castShadow = true;
    bed.receiveShadow = true;
    group.add(bed);

    // 水面丝带
    const wy = 0.13;
    const wd = 0.2;
    const wpos = new Float32Array([
      a.x + nx * -wd, a.y + wy, a.z + nz * -wd,
      a.x + nx * wd, a.y + wy, a.z + nz * wd,
      b.x + nx * -wd, b.y + wy, b.z + nz * -wd,
      b.x + nx * wd, b.y + wy, b.z + nz * wd,
    ]);
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
    wgeo.setIndex([0, 2, 1, 1, 2, 3]);
    wgeo.computeVertexNormals();
    const color = STATUS_COLORS[status] ?? STATUS_COLORS.ok;
    const wmat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: status === 'ok' ? 0.18 : 0.55,
      transparent: true,
      opacity: status === 'ok' ? 0.82 : 0.92,
      roughness: 0.12,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    if (status !== 'ok') wmat.userData.pulse = true;
    const water = new THREE.Mesh(wgeo, wmat);
    group.add(water);
    waterMaterials.push(wmat);

    // 逆坡/陡坡警示杆
    if (status !== 'ok') {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.07, 1.7, 8),
        new THREE.MeshStandardMaterial({ color: status === 'adverse' ? 0xe53935 : 0xfb8c00, emissive: status === 'adverse' ? 0x550000 : 0x442200 }),
      );
      pole.position.set(mid.x, mid.y + 0.95, mid.z);
      pole.castShadow = true;
      group.add(pole);
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({ color: status === 'adverse' ? 0xff2d20 : 0xffb300 }),
      );
      tip.position.set(mid.x, mid.y + 1.85, mid.z);
      tip.userData.pulse = true;
      group.add(tip);
    }
  }
  return { group, waterMaterials };
}

/* ---------------- 水源点 ---------------- */

export interface SourceView {
  group: THREE.Group;
  pulseMats: THREE.MeshBasicMaterial[];
}

export function buildSourceMarker(p: Vec2 & { y: number }): SourceView {
  const group = new THREE.Group();
  group.position.set(p.x, p.y, p.z);

  const concrete = new THREE.MeshStandardMaterial({ color: 0xb8b0a0, roughness: 0.9 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.35, 0.55, 28), concrete);
  base.position.y = 0.22;
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x2f8fe0,
    emissive: 0x0d4a86,
    emissiveIntensity: 0.5,
    roughness: 0.1,
    transparent: true,
    opacity: 0.9,
  });
  const water = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.88, 0.1, 28), waterMat);
  water.position.y = 0.52;
  group.add(water);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.09, 10, 36), concrete);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.52;
  group.add(rim);

  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, 2.4, 8),
    new THREE.MeshStandardMaterial({ color: 0x4f4636, roughness: 0.8 }),
  );
  pole.position.y = 1.7;
  pole.castShadow = true;
  group.add(pole);

  const flag = new THREE.Mesh(
    new THREE.BoxGeometry(0.8, 0.5, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x1f7fd0, emissive: 0x0a3a66, emissiveIntensity: 0.4 }),
  );
  flag.position.set(0.42, 2.6, 0);
  flag.castShadow = true;
  group.add(flag);

  const pulseMat = new THREE.MeshBasicMaterial({
    color: 0x6fc3ff,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.2, 1.45, 40), pulseMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  ring.userData.pulseRing = true;
  group.add(ring);

  return { group, pulseMats: [pulseMat] };
}

/* ---------------- 跌水结构（缺口 + 翼墙 + 阶梯 chute + 落水幕 + 消力池） ---------------- */

let fallTexture: THREE.CanvasTexture | null = null;
function getFallTexture(): THREE.CanvasTexture {
  if (fallTexture) return fallTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(190,230,255,0.95)');
  grad.addColorStop(1, 'rgba(90,170,235,0.85)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 128);
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 7; i++) {
    const x = 4 + i * 9 + (i % 2) * 3;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + 4, 40, x - 4, 80, x + 2, 128);
    ctx.stroke();
  }
  fallTexture = new THREE.CanvasTexture(canvas);
  fallTexture.wrapS = THREE.RepeatWrapping;
  fallTexture.wrapT = THREE.RepeatWrapping;
  fallTexture.colorSpace = THREE.SRGBColorSpace;
  return fallTexture;
}

export interface DropView {
  group: THREE.Group;
  fallMats: THREE.MeshStandardMaterial[];
}

/** 把一簇相邻穿越点合并为一个跌水结构（缺口仍逐条田埂生成） */
export function clusterCrossings(crossings: CrossingInfo[], radius = 2.8): CrossingInfo[][] {
  const clusters: CrossingInfo[][] = [];
  for (const c of crossings) {
    let placed = false;
    for (const cl of clusters) {
      const rep = cl[0];
      if (Math.hypot(rep.point.x - c.point.x, rep.point.z - c.point.z) <= radius) {
        cl.push(c);
        placed = true;
        break;
      }
    }
    if (!placed) clusters.push([c]);
  }
  return clusters;
}

export function buildDropView(cluster: CrossingInfo[]): DropView {
  const rep = cluster[0];
  const group = new THREE.Group();
  group.position.set(rep.point.x, rep.canalY, rep.point.z);
  // 本地 +Z 对齐水流方向
  group.rotation.y = Math.atan2(rep.flow.x, rep.flow.z);

  const concrete = new THREE.MeshStandardMaterial({ color: 0xb3ab99, roughness: 0.9 });
  const fallMats: THREE.MeshStandardMaterial[] = [];

  // 缺口两侧翼墙（沿田埂方向 = 本地 X）
  for (const sx of [-1, 1]) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.25, 1.9), concrete);
    wall.position.set(sx * 1.3, 0.42, 0.05);
    wall.castShadow = true;
    wall.receiveShadow = true;
    group.add(wall);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 2.0), concrete);
    cap.position.set(sx * 1.3, 1.08, 0.05);
    cap.castShadow = true;
    group.add(cap);
  }

  // 阶梯跌水槽（沿下游 +Z 逐级下降）
  const steps = 3;
  for (let i = 0; i < steps; i++) {
    const step = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.18, 0.55), concrete);
    step.position.set(0, -0.02 - i * 0.26, 0.75 + i * 0.52);
    step.castShadow = true;
    step.receiveShadow = true;
    group.add(step);
  }

  // 落水幕
  const tex = getFallTexture().clone();
  tex.needsUpdate = true;
  const fallMat = new THREE.MeshStandardMaterial({
    map: tex,
    color: 0xbfe6ff,
    transparent: true,
    opacity: 0.88,
    roughness: 0.2,
    emissive: 0x2a7fc0,
    emissiveIntensity: 0.35,
    side: THREE.DoubleSide,
  });
  fallMat.userData.fallTexture = tex;
  const fall = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95), fallMat);
  fall.position.set(0, -0.28, 0.55);
  group.add(fall);
  fallMats.push(fallMat);

  // 消力池
  const pool = new THREE.Mesh(
    new THREE.CylinderGeometry(0.75, 0.85, 0.14, 22),
    new THREE.MeshStandardMaterial({ color: 0x2f8fe0, emissive: 0x0d4a86, emissiveIntensity: 0.4, roughness: 0.15, transparent: true, opacity: 0.9 }),
  );
  pool.position.set(0, -0.72, 2.15);
  group.add(pool);

  // 白沫
  const foamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 });
  for (let i = 0; i < 5; i++) {
    const foam = new THREE.Mesh(new THREE.SphereGeometry(0.12 + (i % 3) * 0.05, 8, 6), foamMat);
    foam.position.set((i - 2) * 0.22, -0.62 + (i % 2) * 0.05, 1.95 + (i % 3) * 0.12);
    group.add(foam);
  }

  return { group, fallMats };
}

/* ---------------- 拖拽手柄 ---------------- */

export function createHandleGeometry(): THREE.SphereGeometry {
  return new THREE.SphereGeometry(0.42, 14, 10);
}

export function disposeObject(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const anyObj = obj as unknown as {
      isCSS2DObject?: boolean;
      element?: HTMLElement;
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (anyObj.isCSS2DObject && anyObj.element?.parentNode) {
      anyObj.element.remove();
    }
    if (anyObj.geometry && !(obj as unknown as { userData?: { sharedGeo?: boolean } }).userData?.sharedGeo) {
      anyObj.geometry.dispose();
    }
    const mats = Array.isArray(anyObj.material) ? anyObj.material : anyObj.material ? [anyObj.material] : [];
    for (const m of mats) {
      const mm = m as THREE.Material & { map?: THREE.Texture };
      if (mm.map && mm.map !== fallTexture) mm.map.dispose();
      m.dispose();
    }
  });
}

export { UP };
