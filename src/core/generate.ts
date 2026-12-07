// 按年代耕作制度 + 地形等高线自动生成初始田埂网络：
//  - 等高线田埂（沿等高线的长条埂）
//  - 交叉田埂（连接相邻两条等高线埂、沿最陡下降方向，按 plotSpacing 排布）
// 由此把场地切分为初始丘块。
import type { EraPreset, RidgeData, Vec2 } from './types';
import { TerrainModel, extractContours } from './terrain';
import {
  makeRng,
  polylineLength,
  pointAtArc,
  simplifyPolyline,
  cumulativeLengths,
  clamp,
  distanceToPolyline,
} from './geometry';

export interface RidgeNetwork {
  ridges: RidgeData[];
  levels: number[];
  /** 每个等高线级别对应的等高线链（原始密集点） */
  contoursByLevel: Map<number, Vec2[][]>;
}

function ridgeFromPoints(
  id: string,
  kind: RidgeData['kind'],
  level: number,
  points: Vec2[],
  era: EraPreset,
  levelLow?: number,
): RidgeData {
  // 控制点点距目标：等高线埂约 8m 一个可拖拽点；交叉埂约 5.5m
  const tol = kind === 'contour' ? 1.6 : 1.1;
  const simplified = simplifyPolyline(points, tol);
  // 保证控制点不过于稀疏：按目标间距补点
  const targetSpacing = kind === 'contour' ? 8.5 : 5.5;
  const controls = resampleControls(simplified, targetSpacing);
  return {
    id,
    kind,
    level,
    levelLow,
    points: controls,
    width: era.ridgeWidth,
    height: era.ridgeHeight,
    bermRatio: era.bermRatio,
    gaps: [],
  };
}

/** 简化后若相邻控制点间距过大则线性补点（保留折线形状） */
function resampleControls(pts: Vec2[], spacing: number): Vec2[] {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  const out: Vec2[] = [{ ...pts[0] }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.round(L / spacing));
    for (let k = 1; k <= n; k++) {
      out.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
    }
  }
  return out;
}

/**
 * 构建一条交叉田埂：从上等高线上的种子 S 连接到下等高线链的最近点 T，
 * 用带轻微侧弯的二次贝塞尔采样，保证路径短、平滑、无自交、端点精确咬合。
 * 返回 null 表示该种子所处条带不明确（相邻等高线过远），跳过。
 */
function buildCrossConnector(
  seed: Vec2,
  lowerChains: Vec2[][],
  rng: () => number,
  plotSpacing: number,
): Vec2[] | null {
  let best: { d: number; p: Vec2 } = { d: Infinity, p: seed };
  for (const chain of lowerChains) {
    if (chain.length < 2) continue;
    const hit = distanceToPolyline(seed, chain);
    if (hit.d < best.d) best = { d: hit.d, p: hit.point };
  }
  if (!Number.isFinite(best.d) || best.d < 1) return null;
  const T = best.p;
  const maxConn = Math.max(30, plotSpacing * 1.35);
  if (best.d > maxConn) return null;

  const mx = (seed.x + T.x) / 2;
  const mz = (seed.z + T.z) / 2;
  const dx = T.x - seed.x;
  const dz = T.z - seed.z;
  const L = Math.hypot(dx, dz) || 1e-6;
  const px = -dz / L;
  const pz = dx / L;
  // 侧弯幅度随连接长度增长，方向随机（相邻埂自然错落）
  const bow = clamp(best.d * 0.1, 0.8, 4.0) * (rng() < 0.5 ? -1 : 1);
  const C = { x: mx + px * bow, z: mz + pz * bow };

  const steps = Math.max(5, Math.ceil(L / 2));
  const path: Vec2[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const u = 1 - t;
    path.push({
      x: u * u * seed.x + 2 * u * t * C.x + t * t * T.x,
      z: u * u * seed.z + 2 * u * t * C.z + t * t * T.z,
    });
  }
  return path;
}

export function generateRidgeNetwork(
  terrain: TerrainModel,
  era: EraPreset,
  seed = 20240501,
): RidgeNetwork {
  const rng = makeRng(seed + era.contourInterval * 1000 + era.plotSpacing);
  const levels = terrain.contourLevels(era.contourInterval);
  const contoursByLevel = new Map<number, Vec2[][]>();
  const ridges: RidgeData[] = [];

  // 1) 等高线田埂
  levels.forEach((L, li) => {
    const lines = extractContours(terrain, L);
    const chains = lines.map((l) => l.points);
    contoursByLevel.set(L, chains);
    chains.forEach((chain, ci) => {
      if (chain.length < 4) return;
      ridges.push(
        ridgeFromPoints(`ridge-c-${li}-${ci}`, 'contour', L, chain, era),
      );
    });
  });

  // 2) 交叉田埂：在相邻等高线之间的条带内，沿上方等高线按 plotSpacing 布种，
  //    每个种子用有界平滑弧线连接到下方等高线最近点（避免长链蜿蜒导致失控游走）
  for (let k = 0; k < levels.length - 1; k++) {
    const LLow = levels[k];
    const LHigh = levels[k + 1];
    const upperChains = contoursByLevel.get(LHigh) ?? [];
    const lowerChains = contoursByLevel.get(LLow) ?? [];
    upperChains.forEach((chain, ci) => {
      const total = polylineLength(chain);
      if (total < era.plotSpacing * 0.8) return;
      const cum = cumulativeLengths(chain);
      const count = Math.max(1, Math.round(total / era.plotSpacing));
      for (let n = 0; n < count; n++) {
        // 沿弧长均匀布种 + 抖动
        const s = clamp(
          ((n + 0.5) * total) / count + (rng() - 0.5) * (era.plotSpacing * 0.35),
          1,
          total - 1,
        );
        const seedPt = pointAtArc(chain, cum, s).p;
        const connector = buildCrossConnector(seedPt, lowerChains, rng, era.plotSpacing);
        if (!connector || connector.length < 3) continue;
        const id = `ridge-x-${k}-${ci}-${n}`;
        ridges.push(ridgeFromPoints(id, 'cross', LHigh, connector, era, LLow));
      }
    });
  }

  return { ridges, levels, contoursByLevel };
}
