// 丘块分区：把田埂密集中线栅格化为屏障，对剩余单元格做连通域分析，
// 每个连通域即一个丘块。拖拽田埂后可整体重算（实时重切两侧边界）。
import type { BlockInfo, RidgeData, Vec2 } from './types';
import { TerrainModel, TERRAIN_SIZE } from './terrain';
import { closestOnSegment } from './geometry';

export const LABEL_RES = 220;

export interface BlockLabelGrid {
  res: number;
  cell: number;
  /** res*res：-1 = 田埂/屏障或碎点，>=0 = 丘块序号 */
  labels: Int32Array;
  blocks: BlockInfo[];
  /** 每个丘块包含的单元格数（与 labels 对应） */
  cellCounts: Int32Array;
}

export function cellToWorld(res: number, cell: number, ix: number, iz: number): Vec2 {
  return {
    x: -TERRAIN_SIZE / 2 + (ix + 0.5) * cell,
    z: -TERRAIN_SIZE / 2 + (iz + 0.5) * cell,
  };
}

export function worldToCell(res: number, cell: number, x: number, z: number): { ix: number; iz: number } {
  return {
    ix: Math.floor((x + TERRAIN_SIZE / 2) / cell),
    iz: Math.floor((z + TERRAIN_SIZE / 2) / cell),
  };
}

/** 查询世界点所在丘块序号（带半径向外搜索屏障内点） */
export function labelAt(grid: BlockLabelGrid, x: number, z: number, searchRadiusCells = 0): number {
  const { res, cell, labels } = grid;
  const { ix, iz } = worldToCell(res, cell, x, z);
  if (ix < 0 || iz < 0 || ix >= res || iz >= res) return -1;
  const direct = labels[iz * res + ix];
  if (direct >= 0) return direct;
  for (let r = 1; r <= searchRadiusCells; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const cx = ix + dx;
        const cz = iz + dz;
        if (cx < 0 || cz < 0 || cx >= res || cz >= res) continue;
        const v = labels[cz * res + cx];
        if (v >= 0) return v;
      }
    }
  }
  return -1;
}

const MIN_BLOCK_CELLS = 18;

export function buildPartition(
  terrain: TerrainModel,
  ridges: RidgeData[],
  denseByRidge: Map<string, Vec2[]>,
  palette: number[],
): BlockLabelGrid {
  const res = LABEL_RES;
  const cell = TERRAIN_SIZE / res;
  const barrier = new Uint8Array(res * res);

  // 1) 栅格化所有田埂中线（按埂顶半宽 + 余量作为屏障半径）
  for (const ridge of ridges) {
    const dense = denseByRidge.get(ridge.id) ?? ridge.points;
    if (dense.length < 2) continue;
    const radius = Math.max(cell * 1.05, ridge.width * 0.5 + 0.42);
    const rCells = Math.ceil(radius / cell) + 1;
    for (let s = 0; s < dense.length - 1; s++) {
      const a = dense[s];
      const b = dense[s + 1];
      const ca = worldToCell(res, cell, a.x, a.z);
      const cb = worldToCell(res, cell, b.x, b.z);
      const i0 = clampInt(Math.min(ca.ix, cb.ix) - rCells, 0, res - 1);
      const i1 = clampInt(Math.max(ca.ix, cb.ix) + rCells, 0, res - 1);
      const j0 = clampInt(Math.min(ca.iz, cb.iz) - rCells, 0, res - 1);
      const j1 = clampInt(Math.max(ca.iz, cb.iz) + rCells, 0, res - 1);
      for (let iz = j0; iz <= j1; iz++) {
        for (let ix = i0; ix <= i1; ix++) {
          const c = cellToWorld(res, cell, ix, iz);
          const { d } = closestOnSegment(c, a, b);
          if (d <= radius) barrier[iz * res + ix] = 1;
        }
      }
    }
  }

  // 2) 四连通域
  const rawLabels = new Int32Array(res * res).fill(-1);
  const compCells: number[][] = [];
  const stack: number[] = [];
  for (let k = 0; k < res * res; k++) {
    if (barrier[k] || rawLabels[k] !== -1) continue;
    const compId = compCells.length;
    const cells: number[] = [];
    rawLabels[k] = compId;
    stack.push(k);
    while (stack.length) {
      const cur = stack.pop()!;
      cells.push(cur);
      const cx = cur % res;
      const cz = (cur / res) | 0;
      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx < res - 1 ? cur + 1 : -1,
        cz > 0 ? cur - res : -1,
        cz < res - 1 ? cur + res : -1,
      ];
      for (const nk of neighbors) {
        if (nk < 0) continue;
        if (!barrier[nk] && rawLabels[nk] === -1) {
          rawLabels[nk] = compId;
          stack.push(nk);
        }
      }
    }
    compCells.push(cells);
  }

  // 3) 过滤碎块，紧凑编号
  const labels = new Int32Array(res * res).fill(-1);
  const blocks: BlockInfo[] = [];
  const cellCounts = new Int32Array(compCells.length);
  const areaPerCell = cell * cell;

  compCells.forEach((cells, compId) => {
    if (cells.length < MIN_BLOCK_CELLS) return;
    const blockIndex = blocks.length;
    cellCounts[blockIndex] = cells.length;
    let sx = 0;
    let sz = 0;
    let sy = 0;
    for (const k of cells) {
      const ix = k % res;
      const iz = (k / res) | 0;
      const w = cellToWorld(res, cell, ix, iz);
      sx += w.x;
      sz += w.z;
      sy += terrain.heightAt(w.x, w.z);
      labels[k] = blockIndex;
    }
    const n = cells.length;
    const cx = sx / n;
    const cz = sz / n;
    // 颜色按质心位置哈希取色，拖拽重切时同一区域颜色尽量稳定
    const h = hash2(Math.round(cx / 7), Math.round(cz / 7));
    const color = palette[h % palette.length];
    blocks.push({
      index: blockIndex,
      id: `Q${String(blockIndex + 1).padStart(3, '0')}`,
      cellCount: n,
      area: n * areaPerCell,
      centroid: { x: cx, z: cz },
      meanY: sy / n,
      color: `#${color.toString(16).padStart(6, '0')}`,
      covered: false,
      intake: null,
    });
  });

  return { res, cell, labels, blocks, cellCounts };
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash2(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return Math.abs(h ^ (h >>> 16));
}
