import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SceneEngine } from './three/SceneEngine';
import type { UiState } from './core/types';

const MU = 666.6667; // 1 亩 = 666.67 m²

function fmt(n: number, digits = 1): string {
  return n.toFixed(digits);
}

/** 坡度百分比文本：消除 -0.00 */
function gradeText(grade: number): string {
  const pct = grade * 100;
  if (Math.abs(pct) < 0.005) return '0.00%';
  return `${pct.toFixed(2)}%`;
}

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<SceneEngine | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const e = new SceneEngine(containerRef.current);
    (window as unknown as { __sceneEngine?: SceneEngine }).__sceneEngine = e;
    setEngine(e);
    return () => {
      e.dispose();
      (window as unknown as { __sceneEngine?: SceneEngine }).__sceneEngine = undefined;
      setEngine(null);
    };
  }, []);

  return (
    <div className="app-root">
      <div ref={containerRef} className="scene-container" />
      {engine ? <Overlays engine={engine} /> : <BootLoader />}
    </div>
  );
}

function BootLoader() {
  return (
    <div className="boot-loader">
      <div className="boot-spinner" />
      <div>正在导入地形起伏并按耕作制度切分丘块…</div>
    </div>
  );
}

function Overlays({ engine }: { engine: SceneEngine }) {
  const s = useSyncExternalStore(engine.subscribe, engine.getSnapshot);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && s.mode === 'canal') {
        e.preventDefault();
        engine.finishCanal();
      } else if (e.key === 'Escape') {
        if (s.mode !== 'select') engine.setMode('select');
        else engine.clearSelection();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine, s.mode]);

  return (
    <div className="ui-layer">
      <header className="top-card glass">
        <div className="brand">
          <div className="brand-mark">丘</div>
          <div>
            <h1>丘块 · 田埂 · 水渠 三维耕作场景</h1>
            <p>React + three.js · three-mesh-bvh 地形拾取 / 相交校核</p>
          </div>
        </div>
        <div className="era-switch" role="tablist" aria-label="年代版本">
          {s.eras.map((era) => (
            <button
              key={era.id}
              role="tab"
              aria-selected={s.eraId === era.id}
              className={`era-btn ${s.eraId === era.id ? 'active' : ''}`}
              style={s.eraId === era.id ? { ['--era-accent' as string]: era.accent } : undefined}
              onClick={() => engine.setEra(era.id)}
              title={era.desc}
            >
              <span className="era-year">{era.year}</span>
              <span className="era-name">{era.name}</span>
            </button>
          ))}
        </div>
        <p className="era-desc">{s.eras.find((e) => e.id === s.eraId)?.desc}</p>
      </header>

      <ToolDock engine={engine} s={s} />

      <Inspector engine={engine} s={s} />

      {s.notice && (
        <div key={s.noticeId} className="toast glass">
          <span className="toast-dot" />
          {s.notice}
        </div>
      )}

      {s.warnings.length > 0 && (
        <div className="warn-stack">
          {s.warnings.slice(0, 3).map((w, i) => (
            <div key={i} className="warn-chip">⚠ {w}</div>
          ))}
        </div>
      )}

      <div className="hint-bar glass">{s.hint}</div>

      <div className="legend glass">
        <span><i className="lg sw-ok" />正常渠段</span>
        <span><i className="lg sw-adv" />逆坡（红）</span>
        <span><i className="lg sw-steep" />陡坡（橙）</span>
        <span><i className="lg sw-cov" />灌溉覆盖</span>
        <span><i className="lg sw-ridge" />田埂</span>
      </div>
    </div>
  );
}

/* ---------------- 左侧工具坞 ---------------- */

function ToolDock({ engine, s }: { engine: SceneEngine; s: UiState }) {
  return (
    <aside className="dock glass">
      <div className="dock-group">
        <div className="dock-title">编辑工具</div>
        <div className="tool-grid">
          <ToolButton active={s.mode === 'select'} onClick={() => engine.setMode('select')} icon="cursor" label="选择 / 拖埂" />
          <ToolButton active={s.mode === 'source'} onClick={() => engine.setMode('source')} icon="source" label="放置水源" />
          <ToolButton active={s.mode === 'canal'} onClick={() => engine.setMode('canal')} icon="canal" label="绘制水渠" />
        </div>
      </div>

      <div className="dock-group">
        <div className="dock-title">吸附与显示</div>
        <Toggle label="落点等高线吸附" checked={s.contourSnap} onChange={(v) => engine.setContourSnap(v)} />
        <Toggle label="灌溉覆盖着色" checked={s.showCoverage} onChange={() => engine.toggleCoverage()} />
        <Toggle label="三维标签" checked={s.showLabels} onChange={(v) => engine.setShowLabels(v)} />
      </div>

      <div className="dock-group">
        <div className="dock-title">
          田埂宽度（全部）<b>{fmt(s.globalRidgeWidth, 2)} m</b>
        </div>
        <input
          className="range"
          type="range"
          min={0.25}
          max={2.8}
          step={0.05}
          value={s.globalRidgeWidth}
          onChange={(e) => engine.setGlobalRidgeWidth(parseFloat(e.target.value))}
        />
        <div className="range-ends"><span>窄埂</span><span>宽埂 / 机耕道</span></div>
      </div>

      <div className="dock-group actions">
        <button className="btn btn-primary" onClick={() => engine.loadDemo()}>▶ 载入示例渠系</button>
        <div className="btn-row">
          <button className="btn" disabled={s.mode !== 'canal' && !s.canal.exists} onClick={() => engine.finishCanal()}>
            完成绘制
          </button>
          <button className="btn" disabled={s.canal.pointCount === 0} onClick={() => engine.undoCanalPoint()}>
            撤销落点
          </button>
        </div>
        <div className="btn-row">
          <button className="btn btn-ghost" disabled={!s.canal.exists} onClick={() => engine.clearCanal()}>
            清空渠线
          </button>
          <button className="btn btn-ghost" onClick={() => engine.resetCamera()}>
            复位视角
          </button>
        </div>
      </div>
    </aside>
  );
}

function ToolButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: 'cursor' | 'source' | 'canal'; label: string }) {
  return (
    <button className={`tool-btn ${active ? 'active' : ''}`} onClick={onClick}>
      <span className="tool-icon" dangerouslySetInnerHTML={{ __html: ICONS[icon] }} />
      <span>{label}</span>
    </button>
  );
}

const ICONS: Record<string, string> = {
  cursor: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 3l7 17 2.2-7.2L20.5 10.5z"/></svg>',
  source: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9.5 14a2.5 2.5 0 0 0 2.5 2.5"/></svg>',
  canal: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7c3 0 3 3 6 3s3-3 6-3 3 3 6 3"/><path d="M3 13c3 0 3 3 6 3s3-3 6-3 3 3 6 3"/><path d="M3 19c3 0 3 2 6 2s3-2 6-2 3 2 6 2"/></svg>',
};

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        className={`switch ${checked ? 'on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <i />
      </button>
    </label>
  );
}

/* ---------------- 右侧检查器 ---------------- */

function Inspector({ engine, s }: { engine: SceneEngine; s: UiState }) {
  return (
    <aside className="inspector glass">
      <div className="inspector-scroll">
        <SectionTitle>选中对象</SectionTitle>
        {s.selectedBlock ? <BlockCard engine={engine} s={s} /> : null}
        {s.selectedRidge ? <RidgeCard engine={engine} s={s} /> : null}
        {s.selectionKind === 'canal' && !s.selectedBlock && !s.selectedRidge ? <CanalCard s={s} /> : null}
        {!s.selectedBlock && !s.selectedRidge && s.selectionKind !== 'canal' && (
          <div className="empty-hint">
            在场景中点击<b>丘块</b>查看进水口与灌溉覆盖；点击<b>田埂</b>可拖拽中线并调整宽度；
            或使用左侧工具放置水源、绘制水渠。
          </div>
        )}

        <SectionTitle>
          水渠坡度校核
          <span className={`badge ${s.canal.adverseCount ? 'badge-red' : 'badge-green'}`}>
            {s.canal.exists ? `${s.canal.adverseCount} 逆坡 / ${s.canal.pointCount} 落点` : '未建渠'}
          </span>
        </SectionTitle>
        {s.canal.reports.length === 0 ? (
          <div className="empty-hint">绘制水渠后，每段落点即时重算坡度；逆坡段将在三维场景中标红。</div>
        ) : (
          <div className="table-wrap">
            <table className="slope-table">
              <thead>
                <tr><th>段</th><th>长度m</th><th>坡度</th><th>状态</th></tr>
              </thead>
              <tbody>
                {s.canal.reports.map((r) => (
                  <tr key={r.index} className={`row-${r.status}`}>
                    <td>{r.index + 1}→{r.index + 2}</td>
                    <td>{fmt(r.length)}</td>
                    <td className="num">{gradeText(r.grade)}</td>
                    <td>
                      {r.status === 'adverse' ? <span className="tag tag-red">逆坡</span>
                        : r.status === 'steep' ? <span className="tag tag-orange">陡坡</span>
                        : <span className="tag tag-green">顺坡</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <SectionTitle>穿越田埂 · 缺口与跌水</SectionTitle>
        {s.crossings.length === 0 ? (
          <div className="empty-hint">水渠与田埂相交后，此处列出穿越点；田埂自动开缺口并生成跌水结构。</div>
        ) : (
          <ul className="cross-list">
            {s.crossings.map((c) => (
              <li key={c.id}>
                <span className={`cross-dot ${c.ridgeKind === 'contour' ? 'dot-contour' : 'dot-cross'}`} />
                <div className="cross-text">
                  <b>{c.id}</b> · {c.ridgeKind === 'contour' ? '等高线埂' : '交叉埂'}
                  <span className="mono"> {c.ridgeId}</span>
                  <div className="cross-meta">
                    坐标 ({fmt(c.x)}, {fmt(c.z)}) · 跌水高 {fmt(c.dropHeight, 2)} m
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}

        <SectionTitle>灌溉覆盖范围</SectionTitle>
        <CoverageCard s={s} />
      </div>
    </aside>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="section-title">{children}</h2>;
}

function BlockCard({ engine, s }: { engine: SceneEngine; s: UiState }) {
  const b = s.selectedBlock!;
  return (
    <div className="card card-block">
      <div className="card-head">
        <span className="block-swatch" style={{ background: b.color }} />
        <b>丘块 {b.id}</b>
        <span className={`tag ${b.covered ? 'tag-blue' : 'tag-gray'}`}>{b.covered ? '已灌溉' : '未覆盖'}</span>
      </div>
      <dl className="kv">
        <dt>面积</dt><dd>{fmt(b.area / MU, 2)} 亩（{fmt(b.area, 0)} m²）</dd>
        <dt>质心</dt><dd className="mono">({fmt(b.centroid.x)}, {fmt(b.centroid.z)})</dd>
        <dt>平均高程</dt><dd>{fmt(b.meanY, 2)} m</dd>
        <dt>进水口</dt>
        <dd>
          {b.intake ? (
            <>
              <span className="intake-label">{b.intake.label}</span>
              <span className="mono"> ({fmt(b.intake.x)}, {fmt(b.intake.z)})</span>
            </>
          ) : (
            <span className="muted">渠系未接入</span>
          )}
        </dd>
      </dl>
      <button className="btn btn-primary btn-block" onClick={() => engine.focusSelected()}>聚焦此丘块</button>
    </div>
  );
}

function RidgeCard({ engine, s }: { engine: SceneEngine; s: UiState }) {
  const r = s.selectedRidge!;
  return (
    <div className={`card card-ridge ${r.collision ? 'card-danger' : ''}`}>
      <div className="card-head">
        <span className="ridge-swatch" />
        <b>{r.kind === 'contour' ? '等高线田埂' : '交叉田埂'}</b>
        <span className={`tag ${r.collision ? 'tag-red' : 'tag-green'}`}>{r.collision ? 'BVH 判交' : '正常'}</span>
      </div>
      <dl className="kv">
        <dt>编号</dt><dd className="mono">{r.id}</dd>
        <dt>中线长度</dt><dd>{fmt(r.length)} m</dd>
        <dt>控制点</dt><dd>{r.vertexCount} 个（可拖拽）</dd>
        <dt>穿越缺口</dt><dd>{r.gapCount} 处</dd>
        <dt>埂高</dt><dd>{fmt(r.height, 2)} m</dd>
      </dl>
      <div className="dock-title small">埂顶宽度 <b>{fmt(r.width, 2)} m</b></div>
      <input
        className="range"
        type="range"
        min={0.25}
        max={3}
        step={0.05}
        value={r.width}
        onChange={(e) => engine.setSelectedRidgeWidth(parseFloat(e.target.value))}
      />
      {r.collision && <div className="collision-note">⚠ BVH 相交校核：该埂与相邻田埂发生相交，请拖开中线。</div>}
    </div>
  );
}

function CanalCard({ s }: { s: UiState }) {
  return (
    <div className="card card-canal">
      <div className="card-head"><b>水渠</b><span className="tag tag-blue">{s.canal.complete ? '已完成' : '绘制中'}</span></div>
      <dl className="kv">
        <dt>落点</dt><dd>{s.canal.pointCount} 个</dd>
        <dt>总长</dt><dd>{fmt(s.canal.totalLength)} m</dd>
        <dt>穿越田埂</dt><dd>{s.canal.crossingCount} 处</dd>
        <dt>逆坡 / 陡坡</dt><dd>{s.canal.adverseCount} / {s.canal.steepCount} 段</dd>
      </dl>
      <div className="muted small-text">拖动场景中的青色落点可改线，高程自动重新吸附，坡度与穿越即时重算。</div>
    </div>
  );
}

function CoverageCard({ s }: { s: UiState }) {
  const pct = s.coverage.totalCount ? (s.coverage.coveredCount / s.coverage.totalCount) * 100 : 0;
  return (
    <div className="card">
      <div className="cov-stats">
        <div><b>{s.coverage.coveredCount}</b><span>/ {s.coverage.totalCount} 丘块</span></div>
        <div><b>{fmt(s.coverage.coveredArea / MU, 1)}</b><span>亩覆盖</span></div>
      </div>
      <div className="progress"><i style={{ width: `${pct}%` }} /></div>
      <div className="cov-meta">
        覆盖率 {fmt(pct, 0)}% · 水源块 {s.coverage.sourceBlockId ?? '—'} · 全场 {fmt(s.coverage.totalArea / MU, 1)} 亩
      </div>
    </div>
  );
}
