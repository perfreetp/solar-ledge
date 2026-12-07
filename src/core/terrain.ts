// 地形模型：确定性起伏高度场（可视为"导入的地形起伏"），
// 提供双线性高程查询、法线，以及 Marching Squares 等高线提取。
import type { Vec2 } from './types';
import { clamp } from './geometry';

export const TERRAIN_SIZE = 160; // 场地边长 (m)
export const TERRAIN_HALF = TERRAIN_SIZE / 2;
export const GRID_SEGMENTS = 144; // 高度场网格分段数（与渲染/BVH 一致）

/**
 * 确定性地形高程函数。
 * 总体北高南低（+Z 为下游方向），叠加宽缓丘峦与细起伏，
 * 形成适合梯田的平滑等高线。单位：米。
 */
export function terrainHeight(x: number, z: number): number {
  // 总体倾斜：z=-80(北) 高约 +5.6，z=+80(南) 低约 -1.6
  const slope = 2.0 - 0.045 * (z + TERRAIN_HALF);
  // 宽缓起伏
  const roll1 = 1.7 * Math.sin(x * 0.045 + 1.25) * Math.cos(z * 0.038 - 0.6);
  const roll2 = 0.85 * Math.sin((x + z) * 0.071 + 0.4);
  const roll3 = 0.45 * Math.sin(x * 0.113 - 0.7) * Math.sin(z * 0.092 + 1.1);
  // 两处浅丘 / 洼地
  const moundA = 1.1 * Math.exp(-(((x + 38) ** 2 + (z + 30) ** 2) / (2 * 26 ** 2)));
  const dipB = -0.9 * Math.exp(-(((x - 34) ** 2 + (z - 18) ** 2) / (2 * 30 ** 2)));
  return slope + roll1 + roll2 + roll3 + moundA + dipB;
}

export class TerrainModel {
  readonly size = TERRAIN_SIZE;
  readonly half = TERRAIN_HALF;
  readonly seg = GRID_SEGMENTS;
  readonly step: number;
  readonly heights: Float32Array; // (seg+1)^2，index = j*(seg+1)+i

  constructor() {
    this.step = this.size / this.seg;
    const n = this.seg + 1;
    this.heights = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      const z = -this.half + j * this.step;
      for (let i = 0; i < n; i++) {
        const x = -this.half + i * this.step;
        this.heights[j * n + i] = terrainHeight(x, z);
      }
    }
  }

  /** 网格节点高程 */
  nodeHeight(i: number, j: number): number {
    return this.heights[j * (this.seg + 1) + i];
  }

  /** 双线性插值高程（与渲染网格一致） */
  heightAt(x: number, z: number): number {
    const fx = (x + this.half) / this.step;
    const fz = (z + this.half) / this.step;
    const i = clamp(Math.floor(fx), 0, this.seg - 1);
    const j = clamp(Math.floor(fz), 0, this.seg - 1);
    const tx = clamp(fx - i, 0, 1);
    const tz = clamp(fz - j, 0, 1);
    const n = this.seg + 1;
    const h00 = this.heights[j * n + i];
    const h10 = this.heights[j * n + i + 1];
    const h01 = this.heights[(j + 1) * n + i];
    const h11 = this.heights[(j + 1) * n + i + 1];
    const a = h00 + (h10 - h00) * tx;
    const b = h01 + (h11 - h01) * tx;
    return a + (b - a) * tz;
  }

  /** 高程范围 */
  range(): { min: number; max: number } {
    let min = Infinity;
    let max = -Infinity;
    for (let k = 0; k < this.heights.length; k++) {
      const h = this.heights[k];
      if (h < min) min = h;
      if (h > max) max = h;
    }
    return { min, max };
  }

  /** 给出从 min 对齐 interval 的等高线级别序列 */
  contourLevels(interval: number): number[] {
    const { min, max } = this.range();
    const start = Math.ceil(min / interval) * interval;
    const levels: number[] = [];
    for (let L = start; L <= max - 0.01; L += interval) {
      levels.push(Math.round(L * 1000) / 1000);
    }
    return levels;
  }
}

export interface ContourLine {
  level: number;
  points: Vec2[];
  closed: boolean;
}

interface MSeg {
  ka: string;
  kb: string;
  pa: Vec2;
  pb: Vec2;
}

/**
 * Marching Squares 提取指定高程的所有等高线，并把线段缝合为折线链。
 * 网格分辨率与地形网格相同。
 */
export function extractContours(terrain: TerrainModel, level: number): ContourLine[] {
  const { seg, step, half } = terrain;
  const n = seg + 1;
  const H = (i: number, j: number) => terrain.heights[j * n + i];
  const xOf = (i: number) => -half + i * step;
  const zOf = (j: number) => -half + j * step;

  // 边交点缓存：key -> 世界坐标
  const edgePoint = new Map<string, Vec2>();
  const edgeInterp = (
    key: string,
    xa: number,
    za: number,
    ha: number,
    xb: number,
    zb: number,
    hb: number,
  ): Vec2 => {
    let p = edgePoint.get(key);
    if (!p) {
      const denom = hb - ha;
      const t = Math.abs(denom) < 1e-9 ? 0.5 : clamp((level - ha) / denom, 0, 1);
      p = { x: xa + (xb - xa) * t, z: za + (zb - za) * t };
      edgePoint.set(key, p);
    }
    return p;
  };

  const segments: MSeg[] = [];

  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const x0 = xOf(i);
      const z0 = zOf(j);
      const x1 = xOf(i + 1);
      const z1 = zOf(j + 1);
      // 四角：a 左上(i,j) b 右上(i+1,j) c 右下(i+1,j+1) d 左下(i,j+1)
      const ha = H(i, j);
      const hb = H(i + 1, j);
      const hc = H(i + 1, j + 1);
      const hd = H(i, j + 1);

      const kTop = `h${j}:${i}`; // a-b 水平边（z=z0）
      const kRight = `v${j}:${i + 1}`; // b-c 竖直边（x=x1）
      const kBottom = `h${j + 1}:${i}`; // d-c 水平边（z=z1）
      const kLeft = `v${j}:${i}`; // a-d 竖直边（x=x0）

      const pTop = () => edgeInterp(kTop, x0, z0, ha, x1, z0, hb);
      const pRight = () => edgeInterp(kRight, x1, z0, hb, x1, z1, hc);
      const pBottom = () => edgeInterp(kBottom, x0, z1, hd, x1, z1, hc);
      const pLeft = () => edgeInterp(kLeft, x0, z0, ha, x0, z1, hd);

      // 位掩码：角点高于等高线
      const code =
        (ha > level ? 1 : 0) |
        (hb > level ? 2 : 0) |
        (hc > level ? 4 : 0) |
        (hd > level ? 8 : 0);

      const emit = (k1: string, p1: Vec2, k2: string, p2: Vec2) => {
        segments.push({ ka: k1, kb: k2, pa: p1, pb: p2 });
      };

      switch (code) {
        case 1: // a 高：左-上
          emit(kLeft, pLeft(), kTop, pTop());
          break;
        case 2: // b 高：上-右
          emit(kTop, pTop(), kRight, pRight());
          break;
        case 3: // a,b 高：左-右
          emit(kLeft, pLeft(), kRight, pRight());
          break;
        case 4: // c 高：右-下
          emit(kRight, pRight(), kBottom, pBottom());
          break;
        case 5: // a,c 高（鞍部）：左-上 + 右-下
          emit(kLeft, pLeft(), kTop, pTop());
          emit(kRight, pRight(), kBottom, pBottom());
          break;
        case 6: // b,c 高：上-下
          emit(kTop, pTop(), kBottom, pBottom());
          break;
        case 7: // a,b,c 高：左-下
          emit(kLeft, pLeft(), kBottom, pBottom());
          break;
        case 8: // d 高：下-左
          emit(kBottom, pBottom(), kLeft, pLeft());
          break;
        case 9: // a,d 高：上-下
          emit(kTop, pTop(), kBottom, pBottom());
          break;
        case 10: // b,d 高（鞍部）：上-右 + 下-左
          emit(kTop, pTop(), kRight, pRight());
          emit(kBottom, pBottom(), kLeft, pLeft());
          break;
        case 11: // a,b,d 高：右-下
          emit(kRight, pRight(), kBottom, pBottom());
          break;
        case 12: // c,d 高：左-右
          emit(kLeft, pLeft(), kRight, pRight());
          break;
        case 13: // a,c,d 高：上-右
          emit(kTop, pTop(), kRight, pRight());
          break;
        case 14: // b,c,d 高：左-上
          emit(kLeft, pLeft(), kTop, pTop());
          break;
        default:
          break; // 0 / 15 无交线
      }
    }
  }

  return stitchSegments(segments);
}

/** 把 MS 线段按共享边键缝合为折线 */
function stitchSegments(segments: MSeg[]): ContourLine[] {
  const keyOf = (s: MSeg, which: 'a' | 'b') => (which === 'a' ? s.ka : s.kb);
  const pointOf = (s: MSeg, which: 'a' | 'b') => (which === 'a' ? s.pa : s.pb);

  const keyToSegs = new Map<string, number[]>();
  segments.forEach((s, idx) => {
    for (const k of [s.ka, s.kb]) {
      const arr = keyToSegs.get(k);
      if (arr) arr.push(idx);
      else keyToSegs.set(k, [idx]);
    }
  });

  const used = new Array<boolean>(segments.length).fill(false);
  const lines: ContourLine[] = [];

  const extend = (
    chain: Vec2[],
    endKey: string,
    atEnd: boolean,
  ): { chain: Vec2[]; endKey: string; closed: boolean } => {
    let curKey = endKey;
    const ch = chain.slice();
    let closed = false;
    // 最多迭代线段数+1 防止死循环
    for (let guard = 0; guard <= segments.length + 2; guard++) {
      const candidates = keyToSegs.get(curKey) ?? [];
      let nextIdx = -1;
      for (const si of candidates) {
        if (!used[si]) {
          nextIdx = si;
          break;
        }
      }
      if (nextIdx === -1) break;
      used[nextIdx] = true;
      const s = segments[nextIdx];
      // 找到该段上等于 curKey 的端点，另一端为新端点
      let otherKey: string;
      let otherPoint: Vec2;
      let curPoint: Vec2;
      if (s.ka === curKey) {
        curPoint = s.pa;
        otherKey = s.kb;
        otherPoint = s.pb;
      } else {
        curPoint = s.pb;
        otherKey = s.ka;
        otherPoint = s.pa;
      }
      if (atEnd) {
        ch.push(otherPoint);
      } else {
        ch.unshift(otherPoint);
      }
      curKey = otherKey;
      // 闭合回到链首键？用点重合判断闭环更稳
      const first = ch[0];
      const last = ch[ch.length - 1];
      if (ch.length > 3 && Math.hypot(first.x - last.x, first.z - last.z) < 1e-6) {
        closed = true;
        ch.pop(); // 去掉重复闭合点
        break;
      }
      // 若新键与起始链的另一端键相同也视为闭合
      if (curKey === startKeyRef.key) {
        closed = true;
        break;
      }
    }
    return { chain: ch, endKey: curKey, closed };
  };

  // 用对象保存链首键供 extend 闭包判断
  const startKeyRef = { key: '' };

  for (let si = 0; si < segments.length; si++) {
    if (used[si]) continue;
    used[si] = true;
    const s0 = segments[si];
    // 从 s0 出发，先向 kb 方向延伸末端，再向 ka 方向延伸首端
    let chain: Vec2[] = [s0.pa, s0.pb];
    startKeyRef.key = s0.ka;

    // 末端（pb 端，键 kb）
    const r1 = extend(chain, s0.kb, true);
    chain = r1.chain;
    // 首端（pa 端，键 ka）——注意 extend 会 unshift
    const r2 = extend(chain, s0.ka, false);
    chain = r2.chain;
    const closed = r1.closed || r2.closed;

    // 去除相邻重复点
    const cleaned: Vec2[] = [];
    for (const p of chain) {
      const last = cleaned[cleaned.length - 1];
      if (!last || Math.hypot(last.x - p.x, last.z - p.z) > 1e-4) cleaned.push(p);
    }
    if (cleaned.length >= 2) {
      lines.push({ level: 0, points: cleaned, closed });
    }
  }

  return lines;
}
