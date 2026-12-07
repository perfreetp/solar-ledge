// 二维/折线几何工具：弧长、采样、线段相交、道格拉斯-普克简化等
import type { Vec2 } from './types';

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function dist2(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.sqrt(dist2(a, b));
}

export function polylineLength(pts: Vec2[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

/** 累计弧长表，cum[i] = 从起点到 pts[i] 的弧长 */
export function cumulativeLengths(pts: Vec2[]): number[] {
  const cum = new Array<number>(pts.length).fill(0);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + dist(pts[i - 1], pts[i]);
  return cum;
}

/** 按弧长 s 取折线上的点与切向（水平单位向量） */
export function pointAtArc(
  pts: Vec2[],
  cum: number[],
  s: number,
): { p: Vec2; tangent: Vec2; seg: number } {
  const total = cum[cum.length - 1] ?? 0;
  const ss = clamp(s, 0, total);
  let i = 1;
  while (i < cum.length - 1 && cum[i] < ss) i++;
  const segLen = cum[i] - cum[i - 1] || 1e-6;
  const t = clamp((ss - cum[i - 1]) / segLen, 0, 1);
  const a = pts[i - 1];
  const b = pts[i];
  const p = { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t) };
  const tl = dist(a, b) || 1e-6;
  return { p, tangent: { x: (b.x - a.x) / tl, z: (b.z - a.z) / tl }, seg: i - 1 };
}

/** 沿折线等弧长重采样，返回密集点（含端点） */
export function resamplePolyline(pts: Vec2[], spacing: number): Vec2[] {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  const cum = cumulativeLengths(pts);
  const total = cum[cum.length - 1];
  const n = Math.max(2, Math.round(total / spacing) + 1);
  const out: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    out.push(pointAtArc(pts, cum, s).p);
  }
  return out;
}

/** 点到线段的最近点与参数 t */
export function closestOnSegment(
  p: Vec2,
  a: Vec2,
  b: Vec2,
): { point: Vec2; t: number; d: number } {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const len2 = abx * abx + abz * abz || 1e-12;
  const t = clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / len2, 0, 1);
  const point = { x: a.x + abx * t, z: a.z + abz * t };
  return { point, t, d: dist(p, point) };
}

/** 点到折线的最短距离及最近位置（弧长） */
export function distanceToPolyline(
  p: Vec2,
  pts: Vec2[],
): { d: number; s: number; point: Vec2; seg: number } {
  const cum = cumulativeLengths(pts);
  let best = { d: Infinity, s: 0, point: pts[0], seg: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const c = closestOnSegment(p, pts[i], pts[i + 1]);
    if (c.d < best.d) {
      const segLen = cum[i + 1] - cum[i];
      best = {
        d: c.d,
        s: cum[i] + c.t * segLen,
        point: c.point,
        seg: i,
      };
    }
  }
  return best;
}

export interface SegIntersection {
  point: Vec2;
  /** 在线段 a-b 上的参数 0..1 */
  t: number;
  /** 在线段 c-d 上的参数 0..1 */
  u: number;
}

/** 两线段相交（含端点），返回交点参数 */
export function segmentIntersection(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2,
  eps = 1e-9,
): SegIntersection | null {
  const rjx = b.x - a.x;
  const rjz = b.z - a.z;
  const sjx = d.x - c.x;
  const sjz = d.z - c.z;
  const den = rjx * sjz - rjz * sjx;
  const qpx = c.x - a.x;
  const qpz = c.z - a.z;
  if (Math.abs(den) < eps) {
    // 平行或共线：退化处理（中点最近）
    return null;
  }
  const t = (qpx * sjz - qpz * sjx) / den;
  const u = (qpx * rjz - qpz * rjx) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  const tc = clamp(t, 0, 1);
  return {
    point: { x: a.x + rjx * tc, z: a.z + rjz * tc },
    t: tc,
    u: clamp(u, 0, 1),
  };
}

/** 道格拉斯-普克折线简化（保留控制点用于拖拽） */
export function simplifyPolyline(pts: Vec2[], tolerance: number): Vec2[] {
  if (pts.length <= 2) return pts.map((p) => ({ ...p }));
  const keep = new Array<boolean>(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let maxD = 0;
    let maxI = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const { d } = closestOnSegment(pts[i], pts[i0], pts[i1]);
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxD > tolerance && maxI > 0) {
      keep[maxI] = true;
      stack.push([i0, maxI], [maxI, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]).map((p) => ({ ...p }));
}

/** 确定性伪随机（mulberry32），保证年代生成结果可复现 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
