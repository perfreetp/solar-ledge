// 一键示例：从地形上选取一条横贯场地的长等高线作为渠线走向
// （水源点位于链端），沿弧长均匀落点（高程吸附到地形），
// 跨越若干交叉田埂；其中刻意保留一个错误落点（抬高 0.75m）制造逆坡段，
// 用于演示坡度校核标红与"拖点改线/重新吸附"修复流程。
import type { CanalData, CanalPoint, Vec2 } from './types';
import { TerrainModel, extractContours } from './terrain';
import { cumulativeLengths, pointAtArc, polylineLength, clamp } from './geometry';

export interface DemoCanal {
  source: CanalPoint;
  canal: CanalData;
  /** 逆坡段索引（points[adverseIndex] -> points[adverseIndex+1]） */
  adverseIndex: number;
  contourLevel: number;
}

interface Candidate {
  chain: Vec2[];
  level: number;
  score: number;
}

/** 扫描候选等高线，挑选东西向延展充分、长度适中的链 */
function pickDemoContour(terrain: TerrainModel): Candidate {
  const { min, max } = terrain.range();
  let best: Candidate | null = null;
  const startL = Math.ceil(min * 2) / 2;
  for (let L = startL; L <= max; L += 0.35) {
    const lines = extractContours(terrain, Math.round(L * 100) / 100);
    for (const line of lines) {
      const c = line.points;
      if (c.length < 12) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      for (const p of c) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
      }
      const spanX = maxX - minX;
      const len = polylineLength(c);
      if (spanX < 85 || len < 70) continue;
      // 偏好长度 110~170m、横向跨度大的链
      const lengthFit = 1 - clamp(Math.abs(len - 140) / 140, 0, 1);
      const score = spanX + lengthFit * 60 + len * 0.2;
      if (!best || score > best.score) best = { chain: c, level: L, score };
    }
  }
  if (!best) {
    // 兜底：取最长链
    for (let L = startL; L <= max; L += 0.5) {
      for (const line of extractContours(terrain, L)) {
        const len = polylineLength(line.points);
        if (!best || len > best.score) best = { chain: line.points, level: L, score: len };
      }
    }
  }
  return best!;
}

export function createDemoCanal(terrain: TerrainModel): DemoCanal {
  const picked = pickDemoContour(terrain);
  const chain = picked.chain;
  const cum = cumulativeLengths(chain);
  const total = cum[cum.length - 1];

  // 沿链均匀取约 15 个落点（点距 6~12m）
  const pointCount = clamp(Math.round(total / 9), 10, 18);
  const raw: Vec2[] = [];
  for (let k = 0; k < pointCount; k++) {
    const s = (total * k) / (pointCount - 1);
    raw.push(pointAtArc(chain, cum, s).p);
  }

  // 统一方向：让起点在西侧（x 较小端），水流大致自西向东
  if (raw[0].x > raw[raw.length - 1].x) raw.reverse();

  const points: CanalPoint[] = raw.map((p) => ({
    x: p.x,
    z: p.z,
    y: terrain.heightAt(p.x, p.z),
  }));

  // 刻意的错误落点：中段某点抬高，形成一段逆坡 + 一段陡坡
  const adverseIndex = Math.floor(points.length * 0.45);
  points[adverseIndex + 1].y += 0.75;

  const source = { ...points[0] };
  const canal: CanalData = { points, complete: true, contourSnap: false };
  return { source, canal, adverseIndex, contourLevel: picked.level };
}

/** 把某个水渠落点重新吸附到地形高程（拖点修复逆坡时调用） */
export function resnapPoint(terrain: TerrainModel, p: CanalPoint, contourLevel?: number): void {
  p.y = contourLevel !== undefined && Number.isFinite(contourLevel)
    ? contourLevel
    : terrain.heightAt(p.x, p.z);
}
