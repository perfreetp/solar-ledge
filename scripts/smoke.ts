/* 核心逻辑无头冒烟测试：不依赖 WebGL，验证
 * 地形等高线 -> 年代埂网 -> 分区 -> 示例渠系 -> 坡度校核 -> 穿越/缺口 -> 覆盖 */
import { TerrainModel } from '../src/core/terrain';
import { ERAS } from '../src/core/eras';
import { generateRidgeNetwork } from '../src/core/generate';
import { denseCenterline } from '../src/core/curve';
import { buildPartition } from '../src/core/partition';
import {
  computeSegmentReports,
  findCrossings,
  applyGaps,
  computeCoverage,
  RidgeCurve,
} from '../src/core/analysis';
import { createDemoCanal } from '../src/core/demo';
import { polylineLength } from '../src/core/geometry';

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  | ' + extra : ''}`);
  if (!cond) failures++;
}

const terrain = new TerrainModel();
const r = terrain.range();
console.log(`地形高程范围: ${r.min.toFixed(2)} ~ ${r.max.toFixed(2)}`);

for (const era of ERAS) {
  console.log(`\n=== 年代 ${era.year} ${era.name} (interval=${era.contourInterval}, plot=${era.plotSpacing}) ===`);
  const net = generateRidgeNetwork(terrain, era);
  const contourCount = net.ridges.filter((x) => x.kind === 'contour').length;
  const crossCount = net.ridges.filter((x) => x.kind === 'cross').length;
  console.log(`等高线级别 ${net.levels.length} 个; 等高线埂 ${contourCount} 条; 交叉埂 ${crossCount} 条`);
  check(`${era.id} 埂网非空`, net.ridges.length > 10, `ridges=${net.ridges.length}`);

  const denseByRidge = new Map<string, ReturnType<typeof denseCenterline>>();
  const curves: RidgeCurve[] = [];
  for (const ridge of net.ridges) {
    const dense = denseCenterline(ridge.points, 1.0);
    denseByRidge.set(ridge.id, dense);
    const cum = [0];
    for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + polylineLength([dense[i - 1], dense[i]]));
    curves.push({ ridge, dense, cum });
  }

  const grid = buildPartition(terrain, net.ridges, denseByRidge, era.blockPalette);
  console.log(`分区丘块 ${grid.blocks.length} 个; 标签格 ${grid.res}x${grid.res}`);
  check(`${era.id} 丘块数量合理`, grid.blocks.length >= 8, `blocks=${grid.blocks.length}`);
  const totalArea = grid.blocks.reduce((s, b) => s + b.area, 0);
  console.log(`丘块总面积 ${(totalArea / 10000).toFixed(2)} ha (场地 ${(160 * 160 / 10000).toFixed(2)} ha)`);

  const demo = createDemoCanal(terrain);
  const reports = computeSegmentReports(demo.canal);
  const adverse = reports.filter((x) => x.status === 'adverse');
  const steep = reports.filter((x) => x.status === 'steep');
  console.log(`示例渠 ${demo.canal.points.length} 落点, 总长 ${canalLen(demo.canal.points).toFixed(1)}m; 逆坡段 ${adverse.length}, 陡坡段 ${steep.length}`);
  reports.forEach((rep) => {
    if (rep.status !== 'ok')
      console.log(`   段${rep.index}: 长${rep.length.toFixed(1)}m 高差${rep.rise.toFixed(2)}m 坡度${(rep.grade * 100).toFixed(2)}% [${rep.status}]`);
  });
  check(`${era.id} 示例渠检出逆坡`, adverse.length >= 1, `adverse=${adverse.length}`);

  const crossings = findCrossings(demo.canal, curves, terrain, grid);
  console.log(`水渠穿越田埂 ${crossings.length} 处:`);
  crossings.forEach((c) =>
    console.log(
      `   ${c.id} -> ${c.ridgeId}(${c.ridgeKind}) @(${c.point.x.toFixed(1)},${c.point.z.toFixed(1)}) ` +
        `跌水高 ${c.dropHeight.toFixed(2)}m 两侧块 ${c.blockA}/${c.blockB}`,
    ),
  );
  check(`${era.id} 存在穿越交点`, crossings.length >= 1, `crossings=${crossings.length}`);

  applyGaps(net.ridges, crossings);
  const gapped = net.ridges.filter((x) => x.gaps.length > 0);
  const gapTotal = net.ridges.reduce((s, x) => s + x.gaps.length, 0);
  console.log(`开缺口田埂 ${gapped.length} 条, 缺口总数 ${gapTotal}`);
  check(`${era.id} 缺口已写回`, gapTotal >= crossings.length || gapTotal > 0);

  const cov = computeCoverage(grid, demo.canal, demo.source, crossings);
  console.log(`灌溉覆盖丘块 ${cov.covered.size}/${grid.blocks.length}, 面积 ${(cov.coveredArea / 10000).toFixed(2)} ha; 水源块=${cov.sourceBlock}`);
  check(`${era.id} 覆盖集合非空`, cov.covered.size >= 1, `covered=${cov.covered.size}`);

  // 模拟拖拽修复逆坡：把被抬高的点重新吸附地形
  const fixed = demo.canal.points[demo.adverseIndex + 1];
  fixed.y = terrain.heightAt(fixed.x, fixed.z);
  const reports2 = computeSegmentReports(demo.canal);
  const adverse2 = reports2.filter((x) => x.status === 'adverse');
  check(`${era.id} 拖点吸附后逆坡消除`, adverse2.length === 0, `adverseAfterFix=${adverse2.length}`);
}

function canalLen(pts: { x: number; z: number }[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return L;
}

console.log(`\n${failures === 0 ? 'ALL CORE CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
