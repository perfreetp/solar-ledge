// 水渠分析：逐段坡度校核（逆坡标红）、水渠×田埂相交（开缺口/跌水）、
// 灌溉覆盖图（水源 → 渠线经过的丘块 + 缺口连通的相邻丘块）。
import type {
  CanalData,
  CrossingInfo,
  CoverageState,
  IntakeInfo,
  RidgeData,
  SegmentReport,
  Vec2,
} from './types';
import { BlockLabelGrid, labelAt } from './partition';
import { TerrainModel } from './terrain';
import {
  cumulativeLengths,
  pointAtArc,
  segmentIntersection,
  polylineLength,
} from './geometry';

/** 逆坡阈值：沿水流方向抬升超过 0.4% 即判逆坡 */
export const ADVERSE_GRADE = 0.004;
/** 陡坡阈值：下降超过 9% 提示冲刷 */
export const STEEP_GRADE = -0.09;

export function computeSegmentReports(canal: CanalData): SegmentReport[] {
  const pts = canal.points;
  const reports: SegmentReport[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const rise = b.y - a.y;
    const grade = length > 1e-6 ? rise / length : 0;
    let status: SegmentReport['status'] = 'ok';
    if (grade > ADVERSE_GRADE) status = 'adverse';
    else if (grade < STEEP_GRADE) status = 'steep';
    reports.push({ index: i, length, rise, grade, status });
  }
  return reports;
}

export function canalTotalLength(canal: CanalData): number {
  return polylineLength(canal.points);
}

export interface RidgeCurve {
  ridge: RidgeData;
  dense: Vec2[];
  cum: number[];
}

/** 求水渠各段与所有田埂中线的交点 */
export function findCrossings(
  canal: CanalData,
  ridgeCurves: RidgeCurve[],
  terrain: TerrainModel,
  grid: BlockLabelGrid | null,
): CrossingInfo[] {
  const crossings: CrossingInfo[] = [];
  const pts = canal.points;
  if (pts.length < 2) return crossings;

  for (let ci = 0; ci < pts.length - 1; ci++) {
    const ca = pts[ci];
    const cb = pts[ci + 1];
    for (const rc of ridgeCurves) {
      const { ridge, dense, cum } = rc;
      let best: {
        point: Vec2;
        t: number;
        ridgeS: number;
        seg: number;
        u: number;
      } | null = null;
      for (let ri = 0; ri < dense.length - 1; ri++) {
        const hit = segmentIntersection(ca, cb, dense[ri], dense[ri + 1]);
        if (!hit) continue;
        // 取沿水渠参数 t 最小（最先遇到）的交点
        if (!best || hit.t < best.t) {
          const segLen = cum[ri + 1] - cum[ri] || 1e-6;
          best = {
            point: hit.point,
            t: hit.t,
            ridgeS: cum[ri] + hit.u * segLen,
            seg: ri,
            u: hit.u,
          };
        }
      }
      if (!best) continue;

      const canalY = ca.y + (cb.y - ca.y) * best.t;
      const groundY = terrain.heightAt(best.point.x, best.point.z);
      const ridgeTopY = groundY + ridge.height;
      // 跌水高度：至少体现埂高，兼作结构尺度
      const dropHeight = Math.max(0.45, Math.min(1.8, ridge.height * 1.05 + 0.25));

      // 田埂两侧丘块：沿田埂法向偏移采样
      const arc = pointAtArc(dense, cum, best.ridgeS);
      const nx = -arc.tangent.z;
      const nz = arc.tangent.x;
      let blockA = -1;
      let blockB = -1;
      if (grid) {
        const probe = ridge.width * 0.5 + 1.6;
        blockA = labelAt(grid, best.point.x + nx * probe, best.point.z + nz * probe, 3);
        blockB = labelAt(grid, best.point.x - nx * probe, best.point.z - nz * probe, 3);
        // 若法向采样落到同一格，改用沿水渠方向两侧
        if (blockA === blockB) {
          const fx = cb.x - ca.x;
          const fz = cb.z - ca.z;
          const fl = Math.hypot(fx, fz) || 1;
          const ox = (fx / fl) * 1.8;
          const oz = (fz / fl) * 1.8;
          blockA = labelAt(grid, best.point.x + ox, best.point.z + oz, 3);
          blockB = labelAt(grid, best.point.x - ox, best.point.z - oz, 3);
        }
      }

      const flowLen = Math.hypot(cb.x - ca.x, cb.z - ca.z) || 1;
      crossings.push({
        id: `cross-${crossings.length + 1}`,
        canalSeg: ci,
        ridgeId: ridge.id,
        ridgeKind: ridge.kind,
        point: best.point,
        t: best.t,
        canalY,
        ridgeS: best.ridgeS,
        ridgeTopY,
        dropHeight,
        blockA,
        blockB,
        flow: { x: (cb.x - ca.x) / flowLen, z: (cb.z - ca.z) / flowLen },
      });
    }
  }

  // 同一田埂附近重复交点去重（1.2m 内）
  const dedup: CrossingInfo[] = [];
  for (const c of crossings) {
    const dup = dedup.find(
      (d) => d.ridgeId === c.ridgeId && Math.hypot(d.point.x - c.point.x, d.point.z - c.point.z) < 1.2,
    );
    if (!dup) dedup.push(c);
  }
  dedup.forEach((c, i) => (c.id = `cross-${i + 1}`));
  return dedup;
}

/** 把交点转成田埂缺口数据（合并重叠缺口），写回 ridge.gaps */
export function applyGaps(ridges: RidgeData[], crossings: CrossingInfo[]): void {
  const byRidge = new Map<string, CrossingInfo[]>();
  for (const c of crossings) {
    const arr = byRidge.get(c.ridgeId);
    if (arr) arr.push(c);
    else byRidge.set(c.ridgeId, [c]);
  }
  for (const ridge of ridges) {
    const cs = byRidge.get(ridge.id) ?? [];
    const half = 1.15; // 缺口半宽（容纳渠槽 + 跌水结构）
    const intervals = cs
      .map((c) => ({ s: c.ridgeS, half }))
      .sort((a, b) => a.s - b.s);
    const merged: Array<{ s: number; half: number }> = [];
    for (const g of intervals) {
      const last = merged[merged.length - 1];
      if (last && g.s - g.half <= last.s + last.half) {
        const lo = Math.min(last.s - last.half, g.s - g.half);
        const hi = Math.max(last.s + last.half, g.s + g.half);
        last.s = (lo + hi) / 2;
        last.half = (hi - lo) / 2;
      } else {
        merged.push({ ...g });
      }
    }
    ridge.gaps = merged;
  }
}

/** 沿水渠密集采样，找渠线经过/邻近的丘块及其取水点 */
function canalTouchedBlocks(
  canal: CanalData,
  grid: BlockLabelGrid,
): Map<number, IntakeInfo> {
  const result = new Map<number, IntakeInfo>();
  const pts = canal.points;
  if (pts.length < 2) {
    if (pts.length === 1) {
      const b = labelAt(grid, pts[0].x, pts[0].z, 4);
      if (b >= 0)
        result.set(b, { x: pts[0].x, z: pts[0].z, y: pts[0].y, label: '水源点进水' });
    }
    return result;
  }
  const cum = cumulativeLengths(pts);
  const total = cum[cum.length - 1];
  const step = 1.2;
  for (let s = 0; s <= total; s += step) {
    const arc = pointAtArc(pts, cum, s);
    const b = labelAt(grid, arc.p.x, arc.p.z, 4);
    if (b >= 0 && !result.has(b)) {
      result.set(b, {
        x: arc.p.x,
        z: arc.p.z,
        y: interpolateYAt(canal, s, cum),
        label: '渠线取水口',
      });
    }
  }
  return result;
}

function interpolateYAt(canal: CanalData, s: number, cum: number[]): number {
  const arc = pointAtArc(canal.points, cum, s);
  // pointAtArc 未返回段索引对应的 y；用 seg 近似：重新按 seg 插值
  const i = arc.seg;
  const a = canal.points[i];
  const b = canal.points[Math.min(i + 1, canal.points.length - 1)];
  const segLen = cum[i + 1] - cum[i] || 1e-6;
  const t = (s - cum[i]) / segLen;
  return a.y + (b.y - a.y) * Math.min(1, Math.max(0, t));
}

/** 灌溉覆盖：渠线触及的丘块 + 经缺口连通的相邻丘块（BFS） */
export function computeCoverage(
  grid: BlockLabelGrid,
  canal: CanalData,
  source: Vec2 | null,
  crossings: CrossingInfo[],
): CoverageState {
  const intakeByBlock = canalTouchedBlocks(canal, grid);

  // 缺口连通边
  const adj = new Map<number, Set<number>>();
  const addEdge = (a: number, b: number) => {
    if (a < 0 || b < 0 || a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };
  for (const c of crossings) {
    addEdge(c.blockA, c.blockB);
    // 缺口本身作为两侧丘块的进水点
    const intake: IntakeInfo = {
      x: c.point.x,
      z: c.point.z,
      y: c.canalY,
      label: `${c.id} 跌水缺口`,
    };
    if (c.blockA >= 0 && !intakeByBlock.has(c.blockA)) intakeByBlock.set(c.blockA, intake);
    if (c.blockB >= 0 && !intakeByBlock.has(c.blockB)) intakeByBlock.set(c.blockB, intake);
  }

  const sourceBlock = source ? labelAt(grid, source.x, source.z, 5) : -1;
  const covered = new Set<number>(intakeByBlock.keys());
  if (sourceBlock >= 0) covered.add(sourceBlock);

  // BFS 沿缺口邻接边扩展
  const queue = [...covered];
  while (queue.length) {
    const b = queue.pop()!;
    for (const nb of adj.get(b) ?? []) {
      if (!covered.has(nb)) {
        covered.add(nb);
        queue.push(nb);
      }
    }
  }

  let totalArea = 0;
  let coveredArea = 0;
  for (const blk of grid.blocks) {
    totalArea += blk.area;
    if (covered.has(blk.index)) coveredArea += blk.area;
  }

  return { covered, intakeByBlock, totalArea, coveredArea, sourceBlock };
}

/** 为选中丘块找最近的进水点 */
export function intakeForBlock(
  coverage: CoverageState,
  blockIndex: number,
  centroid: Vec2,
): IntakeInfo | null {
  const direct = coverage.intakeByBlock.get(blockIndex);
  if (direct) return direct;
  // 未直接登记：找距离质心最近的进水点（通过连通覆盖到达）
  if (!coverage.covered.has(blockIndex)) return null;
  let best: IntakeInfo | null = null;
  let bestD = Infinity;
  for (const info of coverage.intakeByBlock.values()) {
    const d = Math.hypot(info.x - centroid.x, info.z - centroid.z);
    if (d < bestD) {
      bestD = d;
      best = info;
    }
  }
  return best;
}
