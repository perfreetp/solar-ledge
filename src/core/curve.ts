// 中心线平滑加密：均匀 Catmull-Rom 样条（经典基函数，数值稳定），
// 端点镜像复制保证曲线经过首尾控制点；
// 网格/拾取/相交/几何扫掠共用同一条密集线。
import type { Vec2 } from './types';
import { resamplePolyline } from './geometry';

function catmullRomUniform(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const t2 = t * t;
  const t3 = t2 * t;
  // 标准 Catmull-Rom 基（张力 0.5）
  const x =
    0.5 *
    (2 * p1.x +
      (-p0.x + p2.x) * t +
      (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
      (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
  const z =
    0.5 *
    (2 * p1.z +
      (-p0.z + p2.z) * t +
      (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
      (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);
  return { x, z };
}

export function denseCenterline(ctrl: Vec2[], spacing = 1.0): Vec2[] {
  if (ctrl.length === 0) return [];
  if (ctrl.length === 1) return [{ ...ctrl[0] }];
  // 防御：控制点含非法值时退化为折线重采样
  if (ctrl.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.z))) {
    return resamplePolyline(
      ctrl.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z)),
      spacing,
    );
  }
  if (ctrl.length === 2) return resamplePolyline(ctrl, spacing);

  const out: Vec2[] = [];
  // 端点镜像：[c0, c0, c1, ..., c_{n-1}, c_{n-1}]
  const ext = [ctrl[0], ...ctrl, ctrl[ctrl.length - 1]];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ext[i];
    const p1 = ext[i + 1];
    const p2 = ext[i + 2];
    const p3 = ext[i + 3];
    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const steps = Math.max(2, Math.ceil(segLen / spacing));
    for (let k = 0; k < steps; k++) {
      if (i > 0 && k === 0) continue; // 段间去重
      const p = catmullRomUniform(p0, p1, p2, p3, k / steps);
      // 数值防御：异常点丢弃
      if (Number.isFinite(p.x) && Number.isFinite(p.z) && Math.abs(p.x) < 1e5 && Math.abs(p.z) < 1e5) {
        out.push(p);
      }
    }
  }
  out.push({ ...ctrl[ctrl.length - 1] });
  return out;
}
