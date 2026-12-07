/* 浏览器端到端冒烟：用系统 Chrome + SwiftShader 无头运行生产包，
 * 验证引擎无运行时错误、UI 数据正确、真实鼠标拖拽编辑链路可用，并截图。 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const shotDir = join(here, 'shots');
mkdirSync(shotDir, { recursive: true });

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://127.0.0.1:4173/';
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  | ' + extra : ''}`);
}

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--ignore-gpu-blocklist',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-dev-shm-usage',
    '--disable-features=Vulkan',
  ],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const notFound = [];
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text());
});
page.on('pageerror', (e) => pageErrors.push(e.message + '\n' + (e.stack || '')));
page.on('requestfailed', (r) => failedRequests.push(`${r.url()} :: ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url()); });
page.on('crash', () => console.log('!! page crashed'));
browser.on('disconnected', () => console.log('!! browser disconnected'));

async function shot(name) {
  try {
    await page.screenshot({ path: join(shotDir, name), timeout: 30000 });
    console.log('screenshot ok:', name);
  } catch (err) {
    console.log('screenshot failed:', name, String(err).split('\n')[0]);
  }
}

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
// 等待引擎挂载并完成首帧
await page.waitForFunction(() => !!window.__sceneEngine, { timeout: 30000 });
await page.waitForTimeout(5000);

const initial = await page.evaluate(() => {
  const e = window.__sceneEngine;
  const s = e.getSnapshot();
  return {
    ready: s.ready,
    eraId: s.eraId,
    ridgeCount: e.network.ridges.length,
    contourRidges: e.network.ridges.filter((r) => r.kind === 'contour').length,
    crossRidges: e.network.ridges.filter((r) => r.kind === 'cross').length,
    blockCount: s.coverage.totalCount,
    coveredCount: s.coverage.coveredCount,
    canalPoints: s.canal.pointCount,
    reports: s.canal.reports.length,
    adverse: s.canal.adverseCount,
    crossings: s.canal.crossingCount,
    labels: document.querySelectorAll('.scene-label').length,
    canvas: (() => {
      const c = document.querySelector('canvas.scene-canvas');
      return c ? { w: c.width, h: c.height } : null;
    })(),
    renderCalls: e.renderer.info.render.calls,
    triangles: e.renderer.info.render.triangles,
    uiText: document.body.innerText,
  };
});
console.log('初始状态:', JSON.stringify({ ...initial, uiText: undefined }, null, 1));

check('引擎就绪', initial.ready);
check('WebGL 画布已创建', !!initial.canvas && initial.canvas.w > 0, JSON.stringify(initial.canvas));
check('渲染调用 > 0', initial.renderCalls > 0, `calls=${initial.renderCalls} tris=${initial.triangles}`);
check('默认年代 1985', initial.eraId === 'era-1985', initial.eraId);
check('埂网 49 条', initial.ridgeCount === 49, `ridges=${initial.ridgeCount}`);
check('丘块数量合理', initial.blockCount >= 40 && initial.blockCount <= 90, `blocks=${initial.blockCount}`);
check('示例渠 18 落点', initial.canalPoints === 18, `points=${initial.canalPoints}`);
check('坡度报告 17 段', initial.reports === 17, `reports=${initial.reports}`);
check('检出 1 段逆坡', initial.adverse === 1, `adverse=${initial.adverse}`);
check('穿越点 8 处', initial.crossings === 8, `crossings=${initial.crossings}`);
check('覆盖丘块 > 0', initial.coveredCount > 0, `covered=${initial.coveredCount}`);
check('三维标签已生成', initial.labels >= 5, `labels=${initial.labels}`);
check('UI 含逆坡文案', initial.uiText.includes('逆坡'));
check('UI 含跌水文案', initial.uiText.includes('跌水'));
check('UI 含年代按钮', initial.uiText.includes('2024') && initial.uiText.includes('1958'));

await shot('01-initial.png');

// ---- 年代切换 2024 ----
await page.click('.era-btn:has-text("2024")');
await page.waitForTimeout(1500);
const era2024 = await page.evaluate(() => {
  const e = window.__sceneEngine;
  return { eraId: e.getSnapshot().eraId, ridges: e.network.ridges.length, blocks: e.getSnapshot().coverage.totalCount, crossings: e.getSnapshot().canal.crossingCount };
});
check('切换 2024 后埂数 19', era2024.eraId === 'era-2024' && era2024.ridges === 19, JSON.stringify(era2024));
await shot('02-era-2024.png');

// ---- 年代切换 1958 ----
await page.click('.era-btn:has-text("1958")');
await page.waitForTimeout(2000);
const era1958 = await page.evaluate(() => {
  const e = window.__sceneEngine;
  return { eraId: e.getSnapshot().eraId, ridges: e.network.ridges.length, blocks: e.getSnapshot().coverage.totalCount };
});
check('切换 1958 后埂数 ~151', era1958.eraId === 'era-1958' && era1958.ridges >= 140, JSON.stringify(era1958));
await shot('03-era-1958.png');

// ---- 回到 1985 ----
await page.click('.era-btn:has-text("1985")');
await page.waitForTimeout(1800);

// ---- 真实鼠标拖拽一条等高线埂的控制点 ----
const dragTarget = await page.evaluate(() => {
  const e = window.__sceneEngine;
  const V = e.camera.position.constructor;
  const rect = e.renderer.domElement.getBoundingClientRect();
  let best = null;
  for (const r of e.network.ridges.filter((x) => x.kind === 'contour')) {
    const idx = Math.floor(r.points.length / 2);
    const p = r.points[idx];
    const y = e.terrain.heightAt(p.x, p.z) + r.height + 0.28;
    const v = new V(p.x, y, p.z).project(e.camera);
    if (v.z > 1) continue;
    const cx = (v.x * 0.5 + 0.5) * rect.width;
    const cy = (-v.y * 0.5 + 0.5) * rect.height;
    const score = Math.abs(v.x) + Math.abs(v.y);
    if (!best || score < best.score) best = { x: rect.left + cx, y: rect.top + cy, score, ridgeId: r.id, idx, px: p.x, pz: p.z };
  }
  return best;
});
check('找到屏幕中央附近的田埂控制点', !!dragTarget, JSON.stringify(dragTarget && { x: dragTarget.x, y: dragTarget.y, ridgeId: dragTarget.ridgeId }));

if (dragTarget) {
  const before = await page.evaluate((t) => {
    const e = window.__sceneEngine;
    const r = e.network.ridges.find((x) => x.id === t.ridgeId);
    return { x: r.points[t.idx].x, z: r.points[t.idx].z };
  }, dragTarget);

  await page.mouse.move(dragTarget.x, dragTarget.y);
  await page.mouse.down();
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      dragTarget.x + (150 * i) / steps,
      dragTarget.y + (70 * i) / steps,
      { steps: 2 },
    );
    await page.waitForTimeout(24);
  }
  await page.mouse.up();
  await page.waitForTimeout(900);

  const after = await page.evaluate((t) => {
    const e = window.__sceneEngine;
    const r = e.network.ridges.find((x) => x.id === t.ridgeId);
    const s = e.getSnapshot();
    return {
      x: r.points[t.idx].x, z: r.points[t.idx].z,
      moved: Math.hypot(r.points[t.idx].x - t.px, r.points[t.idx].z - t.pz),
      selection: s.selectionKind,
      ridgeSelected: s.selectedRidge ? s.selectedRidge.id : null,
      warnings: s.warnings,
      calls: e.renderer.info.render.calls,
    };
  }, dragTarget);
  console.log('拖埂前后:', JSON.stringify({ before, after }, null, 1));
  check('鼠标拖埂使控制点移动 > 1m', after.moved > 1, `moved=${after.moved.toFixed(2)}m`);
  check('拖埂后选中该田埂', after.selection === 'ridge' && after.ridgeSelected === dragTarget.ridgeId, after.ridgeSelected ?? 'null');
  check('拖拽后场景仍在渲染', after.calls > 0, `calls=${after.calls}`);
  await shot('04-after-ridge-drag.png');

  // ---- 全局田埂宽度滑块（真实鼠标点击轨道，触发 React onChange）----
  const slider = page.locator('.dock input.range').first();
  const sb = await slider.boundingBox();
  const wVal = 2.2;
  const fx = (wVal - 0.25) / (2.8 - 0.25);
  await page.mouse.click(sb.x + sb.width * fx, sb.y + sb.height / 2);
  await page.waitForTimeout(900);
  const widthState = await page.evaluate(() => {
    const e = window.__sceneEngine;
    const widths = [...e.network.ridges.map((r) => r.width)];
    return { min: Math.min(...widths), max: Math.max(...widths), global: e.getSnapshot().globalRidgeWidth };
  });
  check('宽度滑块把全部田埂统一加宽', Math.abs(widthState.min - widthState.max) < 0.001 && widthState.min > 2.0, JSON.stringify(widthState));
  await shot('05-width-wide.png');
}

// ---- 完成绘制 → 选中水渠 → 拖逆坡落点重新吸附修复 ----
await page.getByRole('button', { name: '完成绘制' }).click();
await page.waitForTimeout(700);

const fixTarget = await page.evaluate(() => {
  const e = window.__sceneEngine;
  const s = e.getSnapshot();
  const ai = s.canal.reports.find((r) => r.status === 'adverse')?.index;
  if (ai === undefined) return null;
  const pi = ai + 1;
  const p = e.canal.points[pi];
  const V = e.camera.position.constructor;
  const rect = e.renderer.domElement.getBoundingClientRect();
  const project = (x, y, z) => {
    const v = new V(x, y, z).project(e.camera);
    return { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height };
  };
  return {
    pi,
    handle: project(p.x, p.y + 0.3, p.z),
    ground: project(p.x, e.terrain.heightAt(p.x, p.z) + 0.1, p.z),
    adverseBefore: s.canal.adverseCount,
  };
});
check('找到逆坡落点手柄', !!fixTarget, JSON.stringify(fixTarget));

if (fixTarget) {
  await page.mouse.move(fixTarget.handle.x, fixTarget.handle.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(
      fixTarget.handle.x + (fixTarget.ground.x - fixTarget.handle.x) * (i / 10),
      fixTarget.handle.y + (fixTarget.ground.y - fixTarget.handle.y) * (i / 10),
      { steps: 2 },
    );
    await page.waitForTimeout(20);
  }
  await page.mouse.up();
  await page.waitForTimeout(1000);
  const afterFix = await page.evaluate(() => {
    const s = window.__sceneEngine.getSnapshot();
    return { adverse: s.canal.adverseCount, reports: s.canal.reports.map((r) => r.status) };
  });
  console.log('修复后坡度状态:', JSON.stringify(afterFix));
  check('拖点吸附后逆坡消除', afterFix.adverse === 0, `adverse=${afterFix.adverse}`);
  await shot('06-canal-fixed.png');
}

// ---- 面板交互：切换覆盖开关、标签开关 ----
await page.locator('.toggle-row').nth(1).click(); // 灌溉覆盖着色
await page.waitForTimeout(400);
const covToggled = await page.evaluate(() => window.__sceneEngine.getSnapshot().showCoverage);
check('覆盖开关可切换', covToggled === false, `showCoverage=${covToggled}`);
await page.locator('.toggle-row').nth(1).click();

// ---- 点击任一丘块：选中并在右侧显示进水口/覆盖信息 ----
const blockTarget = await page.evaluate(() => {
  const e = window.__sceneEngine;
  const V = e.camera.position.constructor;
  const rect = e.renderer.domElement.getBoundingClientRect();
  const projected = e.grid.blocks.map((b) => {
    let minD = Infinity;
    for (const r of e.network.ridges) {
      const d = e.denseMap.get(r.id) ?? r.points;
      for (let i = 0; i < d.length; i += 3) {
        const dd = Math.hypot(d[i].x - b.centroid.x, d[i].z - b.centroid.z);
        if (dd < minD) minD = dd;
      }
    }
    const v = new V(b.centroid.x, b.meanY + 0.5, b.centroid.z).project(e.camera);
    const x = rect.left + (v.x * 0.5 + 0.5) * rect.width;
    const y = rect.top + (-v.y * 0.5 + 0.5) * rect.height;
    return { b, minD, x, y, behind: v.z > 1 };
  });
  const free = projected.filter((p) => !p.behind && p.x > 300 && p.x < 1230 && p.y > 200 && p.y < 900 && p.minD > 5);
  free.sort((a, c) => c.b.area - a.b.area);
  const pick = free[0] ?? projected.sort((a, c) => c.b.area - a.b.area)[0];
  if (!pick) return null;
  return { x: pick.x, y: pick.y, id: pick.b.id, minD: pick.minD };
});
check('找到可点击的丘块', !!blockTarget, JSON.stringify(blockTarget));
if (blockTarget) {
  await page.mouse.click(blockTarget.x, blockTarget.y);
  await page.waitForTimeout(900);
  const blockSel = await page.evaluate(() => {
    const s = window.__sceneEngine.getSnapshot();
    return { kind: s.selectionKind, id: s.selectedBlock?.id ?? null, intake: s.selectedBlock?.intake?.label ?? null, covered: s.selectedBlock?.covered ?? null };
  });
  console.log('丘块点击结果:', JSON.stringify(blockSel));
  check('点击丘块后选中并显示详情', blockSel.kind === 'block' && !!blockSel.id, JSON.stringify(blockSel));
  await shot('07-block-selected.png');
}

// ---- 控制台错误汇总 ----
await page.waitForTimeout(500);
const errorSummary = {
  consoleErrors: consoleErrors.slice(0, 12),
  pageErrors: pageErrors.slice(0, 5),
  failedRequests: failedRequests.slice(0, 8),
  notFound: notFound.slice(0, 8),
};
writeFileSync(join(shotDir, 'browser-errors.json'), JSON.stringify(errorSummary, null, 2), 'utf8');
console.log('\n控制台错误:', consoleErrors.length, '页面异常:', pageErrors.length, '失败请求:', failedRequests.length, '404:', notFound.length);
if (consoleErrors.length) console.log(consoleErrors.slice(0, 8).join('\n'));
if (pageErrors.length) console.log('PAGE ERRORS:\n' + pageErrors.slice(0, 3).join('\n---\n'));

check('无未捕获页面异常', pageErrors.length === 0, pageErrors[0]?.slice(0, 200) ?? '');
check('无失败网络请求', failedRequests.length === 0, failedRequests[0] ?? '');
check('无 404 资源', notFound.length === 0, notFound.join(','));
// three-mesh-bvh / three / SwiftShader 的提示不算实质性错误
const realConsoleErrors = consoleErrors.filter((t) => !/Download the React DevTools|GL Driver|SwiftShader|GPU stall|WebGL|ANGLE|paint|readPixels|Failed to load resource.*404/i.test(t));
check('无实质性 console.error', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 3).join(' | '));

writeFileSync(
  join(shotDir, 'summary.json'),
  JSON.stringify({ checks: results, initial: { ...initial, uiText: undefined }, errorSummary }, null, 2),
  'utf8',
);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? 'BROWSER CHECKS ALL PASSED' : failed.length + ' CHECK(S) FAILED'}`);
process.exit(failed.length === 0 ? 0 : 1);
