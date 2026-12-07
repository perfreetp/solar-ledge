// SceneEngine：three.js 场景编排 + 指针交互 + 模型/视图同步 + React 状态快照。
// 所有领域计算在 src/core 纯逻辑层；本类负责把模型同步到三维对象并处理编辑交互。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { setupBVH, ensureBVH, getBVH } from './bvhPatch';
import { TerrainModel } from '../core/terrain';
import { ERAS, getEra } from '../core/eras';
import { generateRidgeNetwork, RidgeNetwork } from '../core/generate';
import { denseCenterline } from '../core/curve';
import { buildPartition, BlockLabelGrid, labelAt } from '../core/partition';
import {
  computeSegmentReports,
  findCrossings,
  applyGaps,
  computeCoverage,
  intakeForBlock,
} from '../core/analysis';
import type { RidgeCurve } from '../core/analysis';
import { createDemoCanal } from '../core/demo';
import {
  cumulativeLengths,
  pointAtArc,
  clamp,
  segmentIntersection,
  distanceToPolyline,
} from '../core/geometry';
import {
  createTerrainGeometry,
  createBlockSurfaceGeometry,
  paintBlockColors,
  buildRidgeGeometry,
  buildCanalView,
  buildSourceMarker,
  buildDropView,
  clusterCrossings,
  createHandleGeometry,
  disposeObject,
  BLOCK_LIFT,
} from './builders';
import type { CanalView } from './builders';
import type {
  CanalData,
  CanalPoint,
  CrossingInfo,
  CoverageState,
  RidgeData,
  SegmentReport,
  ToolMode,
  UiState,
  Vec2,
  EraPreset,
} from '../core/types';

type Selection =
  | { kind: 'block'; point: Vec2 }
  | { kind: 'ridge'; id: string }
  | { kind: 'canal' }
  | null;

type DragState =
  | { type: 'ridge'; ridgeId: string; index: number }
  | { type: 'canal'; index: number }
  | { type: 'draw' }
  | null;

const CAM_HOME_POS = new THREE.Vector3(102, 94, 120);
const CAM_HOME_TGT = new THREE.Vector3(0, 0, 0);
const FLOW_DOT_COUNT = 26;

export class SceneEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private labelRenderer: CSS2DRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private clock = new THREE.Clock();
  private raf = 0;
  private resizeObs: ResizeObserver;

  // 模型
  private terrain = new TerrainModel();
  private eraId = 'era-1985';
  private era: EraPreset = getEra(this.eraId);
  private network!: RidgeNetwork;
  private denseMap = new Map<string, Vec2[]>();
  private curves: RidgeCurve[] = [];
  private grid!: BlockLabelGrid;

  private canal: CanalData = { points: [], complete: false, contourSnap: false };
  private source: CanalPoint | null = null;
  private reports: SegmentReport[] = [];
  private crossings: CrossingInfo[] = [];
  private coverage: CoverageState | null = null;

  // 视图对象
  private terrainMesh!: THREE.Mesh;
  private blockMesh!: THREE.Mesh;
  private ridgeGroup = new THREE.Group();
  private ridgeMeshes = new Map<string, THREE.Mesh>();
  private ridgeMats = new Map<string, THREE.MeshStandardMaterial>();
  private ridgeSigs = new Map<string, string>();
  private handleGroup = new THREE.Group();
  private canalViewGroup = new THREE.Group();
  private structureGroup = new THREE.Group();
  private sourceGroup = new THREE.Group();
  private labelGroup = new THREE.Group();
  private previewLine: THREE.Line;
  private previewDot: THREE.Mesh;
  private flowDots: THREE.InstancedMesh;
  private coverageOverlay: THREE.Mesh | null = null;
  private coverageOverlaySig = '';
  private coverageMat = new THREE.MeshBasicMaterial({
    color: 0x2f9bff,
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private handleGeo: THREE.SphereGeometry;
  private ridgeHandleMat: THREE.MeshStandardMaterial;
  private canalHandleMat: THREE.MeshStandardMaterial;
  private ridgeLineMat: THREE.LineBasicMaterial;
  private waterMaterials: THREE.MeshStandardMaterial[] = [];
  private fallMats: THREE.MeshStandardMaterial[] = [];
  private sourceRingMats: THREE.MeshBasicMaterial[] = [];
  private sourceRingMeshes: THREE.Mesh[] = [];

  // 交互状态
  private mode: ToolMode = 'select';
  private contourSnap = false;
  private showCoverage = true;
  private showLabels = true;
  private globalWidth = this.era.ridgeWidth;
  private selection: Selection = null;
  private selectedBlockIndex = -1;
  private drag: DragState = null;
  private downInfo: { x: number; y: number; moved: boolean } | null = null;
  private lastDrawPoint: Vec2 | null = null;
  private needsRefresh = false;
  private gridDirty = true;
  private colorsDirty = true;
  private canalDirty = true;
  private sourceDirty = true;
  private crossingSig = '';
  private camTween: { t: number; dur: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTgt: THREE.Vector3; toTgt: THREE.Vector3 } | null = null;

  // React 状态订阅
  private state: UiState;
  private listeners = new Set<() => void>();
  private notice = '欢迎：已载入 1985 集体化条田示例场景。可切换年代、拖埂、画渠、校核坡度。';
  private noticeId = 1;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(container: HTMLElement) {
    setupBVH();
    this.container = container;

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'scene-canvas';
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'label-layer';
    container.appendChild(this.labelRenderer.domElement);

    this.scene.background = new THREE.Color(0xcfe2f0);
    this.scene.fog = new THREE.Fog(0xcfe2f0, 230, 420);

    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.5, 1200);
    this.camera.position.copy(CAM_HOME_POS);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(CAM_HOME_TGT);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 14;
    this.controls.maxDistance = 280;
    this.controls.update();

    this.setupLights();
    this.setupStaticScene();

    // 手柄共享资源（也构建 BVH 以便统一走加速射线）
    this.handleGeo = createHandleGeometry();
    ensureBVH(this.handleGeo);
    this.ridgeHandleMat = new THREE.MeshStandardMaterial({ color: 0xffb020, emissive: 0x9a5a00, emissiveIntensity: 0.7, roughness: 0.4 });
    this.canalHandleMat = new THREE.MeshStandardMaterial({ color: 0x39e6ff, emissive: 0x0a6f8a, emissiveIntensity: 0.8, roughness: 0.3 });
    this.ridgeLineMat = new THREE.LineBasicMaterial({ color: 0xffd34d });

    // 预览橡皮筋
    const prevGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    this.previewLine = new THREE.Line(prevGeo, new THREE.LineBasicMaterial({ color: 0x1f7fd0, transparent: true, opacity: 0.9 }));
    this.previewLine.visible = false;
    this.scene.add(this.previewLine);
    this.previewDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.35, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0x1f7fd0 }),
    );
    this.previewDot.visible = false;
    this.scene.add(this.previewDot);

    // 水流动点
    const dotGeo = new THREE.SphereGeometry(0.26, 8, 6);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xd6f0ff });
    this.flowDots = new THREE.InstancedMesh(dotGeo, dotMat, FLOW_DOT_COUNT);
    this.flowDots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flowDots.visible = false;
    this.scene.add(this.flowDots);

    this.scene.add(this.ridgeGroup, this.handleGroup, this.canalViewGroup, this.structureGroup, this.sourceGroup, this.labelGroup);

    // 初始模型：1985 年代埂网 + 分区
    this.rebuildNetworkAndPartition();

    // 自动载入示例渠系（含一处逆坡，便于首屏展示全部能力）
    this.loadDemo(true);

    this.bindEvents();
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);

    this.state = this.buildUiState();
    this.raf = requestAnimationFrame(this.animate);
  }

  /* ---------------- 场景基础 ---------------- */

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xe8f2ff, 0x6f7d4f, 1.05);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
    sun.position.set(80, 120, 50);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -95;
    sun.shadow.camera.right = 95;
    sun.shadow.camera.top = 95;
    sun.shadow.camera.bottom = -95;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 320;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbfd8ff, 0.35);
    fill.position.set(-70, 60, -80);
    this.scene.add(fill);
  }

  private setupStaticScene(): void {
    const terrainGeo = createTerrainGeometry(this.terrain);
    ensureBVH(terrainGeo);
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    this.terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.userData.isTerrain = true;
    this.scene.add(this.terrainMesh);
  }

  /** 重建年代埂网、密集中线、分区与丘块色面（年代切换时） */
  private rebuildNetworkAndPartition(): void {
    // 清理旧田埂网格
    for (const mesh of this.ridgeMeshes.values()) {
      this.ridgeGroup.remove(mesh);
      mesh.geometry.dispose();
      (mesh.geometry as unknown as { disposeBoundsTree?: () => void }).disposeBoundsTree?.();
      const mat = this.ridgeMats.get(mesh.userData.ridgeId as string);
      mat?.dispose();
    }
    this.ridgeMeshes.clear();
    this.ridgeMats.clear();
    this.ridgeSigs.clear();
    this.denseMap.clear();

    this.network = generateRidgeNetwork(this.terrain, this.era);
    for (const ridge of this.network.ridges) {
      this.denseMap.set(ridge.id, denseCenterline(ridge.points, 1.1));
      const geo = buildRidgeGeometry(ridge, this.terrain, this.denseMap.get(ridge.id));
      const mat = new THREE.MeshStandardMaterial({
        color: this.era.ridgeColor,
        roughness: 1,
        metalness: 0,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.ridgeId = ridge.id;
      this.ridgeGroup.add(mesh);
      this.ridgeMeshes.set(ridge.id, mesh);
      this.ridgeMats.set(ridge.id, mat);
      this.ridgeSigs.set(ridge.id, '');
    }

    this.grid = buildPartition(this.terrain, this.network.ridges, this.denseMap, this.era.blockPalette);
    this.gridVersion++;
    if (!this.blockMesh) {
      const blockGeo = createBlockSurfaceGeometry(this.grid, this.terrain);
      const blockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 });
      this.blockMesh = new THREE.Mesh(blockGeo, blockMat);
      this.blockMesh.receiveShadow = true;
      this.scene.add(this.blockMesh);
    } else {
      // 分辨率固定，几何拓扑不变；仅重绘颜色（灌溉覆盖由独立叠加层表现）
      paintBlockColors(this.blockMesh.geometry, this.grid, null, -1, false);
    }
    this.gridDirty = false;
    this.colorsDirty = true;
    this.crossingSig = '';
    this.selection = null;
    this.selectedBlockIndex = -1;
  }

  /* ---------------- React 订阅 ---------------- */

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): UiState => this.state;

  private emit(): void {
    this.state = this.buildUiState();
    this.listeners.forEach((l) => l());
  }

  private notify(text: string): void {
    this.notice = text;
    this.noticeId++;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = '';
      this.noticeId++;
      this.emit();
    }, 5200);
    this.emit();
  }

  /* ---------------- 公开动作（供 React 调用） ---------------- */

  setEra(eraId: string): void {
    if (eraId === this.eraId) return;
    this.eraId = eraId;
    this.era = getEra(eraId);
    this.globalWidth = this.era.ridgeWidth;
    this.rebuildNetworkAndPartition();
    // 渠系保留，按新埂网重新分析
    this.canalDirty = true;
    this.scheduleRefresh();
    this.notify(`已切换到 ${this.era.year} 年「${this.era.name}」：丘块划分与田埂宽度整体更换，渠系穿越关系已重算。`);
  }

  setMode(mode: ToolMode): void {
    if (mode === 'canal' && (!this.source || this.canal.points.length === 0)) {
      this.mode = 'source';
      this.applyModeControls();
      this.emit();
      this.notify('请先在地形上点击放置水源点（进水口），水渠会从该点开始。');
      return;
    }
    this.mode = mode;
    this.applyModeControls();
    if (mode === 'canal') this.selection = { kind: 'canal' };
    this.scheduleRefresh();
    this.emit();
  }

  setContourSnap(on: boolean): void {
    this.contourSnap = on;
    if (on && this.canal.points.length) {
      for (const p of this.canal.points) {
        p.y = this.nearestContourLevel(this.terrain.heightAt(p.x, p.z));
      }
      this.canal.contourSnap = true;
      this.canalDirty = true;
      this.scheduleRefresh();
    } else {
      this.canal.contourSnap = false;
    }
    this.emit();
  }

  toggleCoverage(): void {
    this.showCoverage = !this.showCoverage;
    this.colorsDirty = true;
    this.scheduleRefresh();
    this.emit();
  }

  setShowLabels(on: boolean): void {
    this.showLabels = on;
    this.labelGroup.visible = on;
    this.emit();
  }

  setGlobalRidgeWidth(w: number): void {
    this.globalWidth = w;
    for (const r of this.network.ridges) r.width = w;
    this.gridDirty = true;
    this.scheduleRefresh();
  }

  setSelectedRidgeWidth(w: number): void {
    if (this.selection?.kind !== 'ridge') return;
    const ridgeId = this.selection.id;
    const r = this.network.ridges.find((x) => x.id === ridgeId);
    if (!r) return;
    r.width = w;
    this.gridDirty = true;
    this.scheduleRefresh();
    this.emit();
  }

  finishCanal(): void {
    if (this.canal.points.length < 2) {
      this.notify('至少需要两个落点才能成渠。');
      return;
    }
    this.canal.complete = true;
    this.mode = 'select';
    this.applyModeControls();
    this.selection = { kind: 'canal' };
    this.canalDirty = true;
    this.scheduleRefresh();
    const adverse = this.reports.filter((r) => r.status === 'adverse').length;
    this.notify(adverse > 0 ? `水渠已完成：检出 ${adverse} 段逆坡（红色），拖动青色落点重新吸附高程即可改线。` : '水渠已完成，坡度校核全部通过。');
  }

  undoCanalPoint(): void {
    if (this.canal.points.length > 1) {
      this.canal.points.pop();
      this.canal.complete = false;
      this.canalDirty = true;
      this.scheduleRefresh();
      this.emit();
    }
  }

  clearCanal(): void {
    this.canal = this.source
      ? { points: [{ ...this.source }], complete: false, contourSnap: this.contourSnap }
      : { points: [], complete: false, contourSnap: this.contourSnap };
    this.crossings = [];
    this.crossingSig = '';
    this.canalDirty = true;
    this.clearGroup(this.structureGroup);
    this.fallMats = [];
    this.clearLabels();
    this.scheduleRefresh();
    this.notify('渠线已清空，可从水源点重新绘制。');
  }

  loadDemo(silent = false): void {
    const demo = createDemoCanal(this.terrain);
    this.source = demo.source;
    this.canal = demo.canal;
    this.canal.contourSnap = this.contourSnap;
    this.mode = 'select';
    this.applyModeControls();
    this.selection = { kind: 'canal' };
    this.canalDirty = true;
    this.sourceDirty = true;
    this.crossingSig = '';
    this.scheduleRefresh();
    if (!silent) this.notify('已载入示例渠系：红色为逆坡段，可拖动青色落点修复；紫色跌水与田埂缺口自动生成。');
  }

  resetCamera(): void {
    this.startCamTween(CAM_HOME_POS.clone(), CAM_HOME_TGT.clone(), 0.9);
  }

  focusSelected(): void {
    const idx = this.resolveSelectedBlock();
    if (idx < 0) return;
    const blk = this.grid.blocks[idx];
    const toTgt = new THREE.Vector3(blk.centroid.x, blk.meanY, blk.centroid.z);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const toPos = toTgt.clone().add(dir.multiplyScalar(62));
    toPos.y = Math.max(toPos.y, toTgt.y + 34);
    this.startCamTween(toPos, toTgt, 0.8);
  }

  clearSelection(): void {
    this.selection = null;
    this.selectedBlockIndex = -1;
    this.colorsDirty = true;
    this.scheduleRefresh();
    this.emit();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.resizeObs.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('dblclick', this.onDblClick);
    this.controls.dispose();
    this.listeners.clear();
    this.coverageOverlay?.geometry.dispose();
    this.coverageMat.dispose();
    this.renderer.dispose();
    this.handleGeo.dispose();
    this.ridgeHandleMat.dispose();
    this.canalHandleMat.dispose();
    this.ridgeLineMat.dispose();
    if (el.parentNode) el.parentNode.removeChild(el);
    const ll = this.labelRenderer.domElement;
    if (ll.parentNode) ll.parentNode.removeChild(ll);
  }

  /* ---------------- 交互绑定 ---------------- */

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('dblclick', this.onDblClick);
  }

  private applyModeControls(): void {
    const buttons = this.controls.mouseButtons as unknown as Record<string, unknown>;
    const touches = this.controls.touches as unknown as Record<string, unknown>;
    if (this.mode === 'select') {
      buttons.LEFT = THREE.MOUSE.ROTATE;
      buttons.MIDDLE = THREE.MOUSE.DOLLY;
      buttons.RIGHT = THREE.MOUSE.PAN;
      touches.ONE = THREE.TOUCH.ROTATE;
      touches.TWO = THREE.TOUCH.DOLLY_PAN;
      this.renderer.domElement.style.cursor = 'default';
    } else {
      // 绘制模式：左键/单指留给画点，不触发相机旋转；右键平移、滚轮缩放保留
      buttons.LEFT = null;
      buttons.MIDDLE = THREE.MOUSE.DOLLY;
      buttons.RIGHT = THREE.MOUSE.PAN;
      touches.ONE = null;
      touches.TWO = THREE.TOUCH.DOLLY_PAN;
      this.renderer.domElement.style.cursor = 'crosshair';
    }
  }

  private updateNdc(e: PointerEvent | MouseEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** BVH 加速的地形射线拾取，返回交点世界坐标 */
  private raycastGround(e: PointerEvent | MouseEvent): THREE.Vector3 | null {
    this.updateNdc(e);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    (this.raycaster as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
    return hits.length > 0 ? hits[0].point : null;
  }

  private pickHandle(e: PointerEvent): { kind: 'ridgeHandle'; ridgeId: string; index: number } | { kind: 'canalHandle'; index: number } | null {
    this.updateNdc(e);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    (this.raycaster as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const hits = this.raycaster.intersectObjects(this.handleGroup.children, false);
    for (const hit of hits) {
      const ud = hit.object.userData as { kind?: string; ridgeId?: string; index?: number };
      if (ud.kind === 'ridgeHandle' && ud.ridgeId !== undefined && ud.index !== undefined) {
        return { kind: 'ridgeHandle', ridgeId: ud.ridgeId, index: ud.index };
      }
      if (ud.kind === 'canalHandle' && ud.index !== undefined) {
        return { kind: 'canalHandle', index: ud.index };
      }
    }
    return null;
  }

  private pickRidge(e: PointerEvent): { mesh: THREE.Mesh; ridgeId: string; point: THREE.Vector3 } | null {
    this.updateNdc(e);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    (this.raycaster as unknown as { firstHitOnly: boolean }).firstHitOnly = true;
    const meshes = [...this.ridgeMeshes.values()];
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const mesh = hits[0].object as THREE.Mesh;
    return { mesh, ridgeId: mesh.userData.ridgeId as string, point: hits[0].point };
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.downInfo = { x: e.clientX, y: e.clientY, moved: false };

    if (this.mode === 'source') {
      const g = this.raycastGround(e);
      if (g) this.placeSource(g.x, g.z, g.y);
      return;
    }

    if (this.mode === 'canal') {
      const g = this.raycastGround(e);
      if (g) {
        this.addCanalPoint(g.x, g.z, g.y);
        this.lastDrawPoint = { x: g.x, z: g.z };
      }
      this.drag = { type: 'draw' };
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      return;
    }

    // select 模式：优先手柄
    const handle = this.pickHandle(e);
    if (handle) {
      this.controls.enabled = false;
      if (handle.kind === 'ridgeHandle') {
        this.selection = { kind: 'ridge', id: handle.ridgeId };
        this.drag = { type: 'ridge', ridgeId: handle.ridgeId, index: handle.index };
      } else {
        this.selection = { kind: 'canal' };
        this.drag = { type: 'canal', index: handle.index };
      }
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      this.scheduleRefresh();
      this.emit();
      return;
    }

    // 其次田埂本体：选中并拖拽最近控制点
    const ridgeHit = this.pickRidge(e);
    if (ridgeHit) {
      const ridge = this.network.ridges.find((r) => r.id === ridgeHit.ridgeId);
      if (ridge) {
        this.selection = { kind: 'ridge', id: ridge.id };
        let bestI = 0;
        let bestD = Infinity;
        ridge.points.forEach((p, i) => {
          const d = Math.hypot(p.x - ridgeHit.point.x, p.z - ridgeHit.point.z);
          if (d < bestD) {
            bestD = d;
            bestI = i;
          }
        });
        this.controls.enabled = false;
        this.drag = { type: 'ridge', ridgeId: ridge.id, index: bestI };
        try {
          this.renderer.domElement.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        this.scheduleRefresh();
        this.emit();
        return;
      }
    }
    // 空白处：交给 OrbitControls 旋转；点击在 pointerup 处理为丘块选择
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.downInfo) {
      if (Math.hypot(e.clientX - this.downInfo.x, e.clientY - this.downInfo.y) > 6) this.downInfo.moved = true;
    }

    const g = this.raycastGround(e);

    // 橡皮筋预览
    if (this.mode === 'canal' && g && this.canal.points.length > 0) {
      const last = this.canal.points[this.canal.points.length - 1];
      const pos = this.previewLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, last.x, last.y + 0.2, last.z);
      pos.setXYZ(1, g.x, g.y + 0.2, g.z);
      pos.needsUpdate = true;
      this.previewLine.visible = true;
      this.previewDot.position.set(g.x, g.y + 0.2, g.z);
      this.previewDot.visible = true;
    } else if (this.mode === 'source' && g) {
      this.previewLine.visible = false;
      this.previewDot.position.set(g.x, g.y + 0.2, g.z);
      this.previewDot.visible = true;
    } else {
      this.previewLine.visible = false;
      this.previewDot.visible = false;
    }

    const drag = this.drag;
    if (drag?.type === 'ridge') {
      if (!g) return;
      const ridge = this.network.ridges.find((r) => r.id === drag.ridgeId);
      if (!ridge) return;
      ridge.points[drag.index] = { x: clamp(g.x, -79, 79), z: clamp(g.z, -79, 79) };
      this.denseMap.set(ridge.id, denseCenterline(ridge.points, 1.1));
      this.gridDirty = true;
      this.colorsDirty = true;
      this.scheduleRefresh();
      return;
    }

    if (drag?.type === 'canal') {
      if (!g) return;
      const p = this.canal.points[drag.index];
      if (!p) return;
      p.x = clamp(g.x, -79, 79);
      p.z = clamp(g.z, -79, 79);
      p.y = this.snapY(g.x, g.z, g.y);
      this.canalDirty = true;
      this.scheduleRefresh();
      return;
    }

    if (drag?.type === 'draw' && (e.buttons & 1) === 1 && g) {
      const last = this.lastDrawPoint ?? this.canal.points[this.canal.points.length - 1];
      if (last && Math.hypot(g.x - last.x, g.z - last.z) >= 3.4) {
        this.addCanalPoint(g.x, g.z, g.y);
        this.lastDrawPoint = { x: g.x, z: g.z };
      }
      return;
    }

    // 悬停光标
    if (this.mode === 'select' && !this.drag) {
      const h = this.pickHandle(e);
      const r = h ? null : this.pickRidge(e);
      this.renderer.domElement.style.cursor = h || r ? 'pointer' : 'default';
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    const wasDrag = this.drag;
    this.drag = null;
    this.controls.enabled = true;

    if (wasDrag && (wasDrag.type === 'ridge' || wasDrag.type === 'canal')) {
      this.scheduleRefresh();
      this.emit();
    }

    // 单击（无拖动）在 select 模式下选择丘块
    if (this.mode === 'select' && this.downInfo && !this.downInfo.moved && e.button === 0 && !wasDrag) {
      const g = this.raycastGround(e);
      if (g) {
        const blockIdx = labelAt(this.grid, g.x, g.z, 2);
        if (blockIdx >= 0) {
          this.selection = { kind: 'block', point: { x: g.x, z: g.z } };
        } else {
          this.selection = null;
        }
        this.colorsDirty = true;
        this.scheduleRefresh();
        this.emit();
      }
    }
    this.downInfo = null;
    this.lastDrawPoint = null;
  };

  private onDblClick = (): void => {
    if (this.mode === 'canal') this.finishCanal();
  };

  /* ---------------- 模型编辑辅助 ---------------- */

  private snapY(x: number, z: number, groundY: number): number {
    if (!this.contourSnap) return groundY;
    return this.nearestContourLevel(this.terrain.heightAt(x, z));
  }

  private nearestContourLevel(y: number): number {
    let best = this.network.levels[0] ?? y;
    let bd = Infinity;
    for (const L of this.network.levels) {
      const d = Math.abs(L - y);
      if (d < bd) {
        bd = d;
        best = L;
      }
    }
    return best;
  }

  private placeSource(x: number, z: number, y: number): void {
    const p: CanalPoint = { x, z, y: this.snapY(x, z, y) };
    this.source = p;
    if (this.canal.points.length === 0) {
      this.canal = { points: [{ ...p }], complete: false, contourSnap: this.contourSnap };
    } else {
      this.canal.points[0] = { ...p };
    }
    this.sourceDirty = true;
    this.canalDirty = true;
    this.mode = 'canal';
    this.applyModeControls();
    this.selection = { kind: 'canal' };
    this.notify('水源点已放下：沿等高线点击或按住左键拖拽，逐点落点会吸附高程。双击/回车完成。');
    this.scheduleRefresh();
    this.emit();
  }

  private addCanalPoint(x: number, z: number, groundY: number): void {
    if (this.canal.points.length === 0 && this.source) {
      this.canal.points.push({ ...this.source });
    }
    const y = this.snapY(x, z, groundY);
    const last = this.canal.points[this.canal.points.length - 1];
    if (last && Math.hypot(last.x - x, last.z - z) < 0.7) return;
    this.canal.points.push({ x, z, y });
    this.canal.complete = false;
    this.canalDirty = true;
    this.scheduleRefresh();
  }

  /* ---------------- 帧同步 ---------------- */

  private scheduleRefresh(): void {
    this.needsRefresh = true;
  }

  private resolveSelectedBlock(): number {
    if (this.selection?.kind !== 'block') return -1;
    return labelAt(this.grid, this.selection.point.x, this.selection.point.z, 2);
  }

  /** 拖埂时用 BVH 与相邻田埂做几何相交快判，再用中线精确复核（排除端点设计性连接） */
  private checkRidgeCollision(ridgeId: string): void {
    const ridge = this.network.ridges.find((r) => r.id === ridgeId);
    const mesh = this.ridgeMeshes.get(ridgeId);
    if (!ridge || !mesh) return;
    const dragGeo = mesh.geometry;
    let conflict = false;
    let withId = '';
    const identity = new THREE.Matrix4();
    for (const other of this.network.ridges) {
      if (other.id === ridgeId) continue;
      const om = this.ridgeMeshes.get(other.id);
      if (!om) continue;
      const bvh = getBVH(om.geometry);
      let bvhHit = false;
      if (bvh) {
        try {
          bvhHit = bvh.intersectsGeometry(dragGeo, identity);
        } catch {
          bvhHit = false;
        }
      }
      if (bvhHit && this.centerlineConflict(ridge, other)) {
        conflict = true;
        withId = other.id;
        break;
      }
    }
    if (ridge.collision !== conflict) {
      ridge.collision = conflict;
      ridge.collisionText = conflict ? `与相邻田埂 ${withId} 发生相交` : undefined;
    }
  }

  /** 中线级冲突：中段 proper crossing 或平行贴近到埂体宽度重叠 */
  private centerlineConflict(a: RidgeData, b: RidgeData): boolean {
    const da = this.denseMap.get(a.id) ?? a.points;
    const db = this.denseMap.get(b.id) ?? b.points;
    // 1) 线段 proper 相交（排除端点 T 接）
    for (let i = 0; i < da.length - 1; i++) {
      for (let j = 0; j < db.length - 1; j++) {
        const hit = segmentIntersection(da[i], da[i + 1], db[j], db[j + 1]);
        if (!hit) continue;
        const t = segParam(da[i], da[i + 1], hit.point);
        const u = segParam(db[j], db[j + 1], hit.point);
        if (t > 0.04 && t < 0.96 && u > 0.04 && u < 0.96) return true;
      }
    }
    // 2) 中段距离过近（埂体扫掠重叠）
    const threshold = ((a.width + b.width) * 0.5 * 0.92);
    for (let i = 2; i < da.length - 2; i += 2) {
      const hit = distanceToPolyline(da[i], db);
      if (hit.d < threshold) return true;
    }
    return false;
  }

  private refresh(): void {
    // 分区
    if (this.gridDirty) {
      this.grid = buildPartition(this.terrain, this.network.ridges, this.denseMap, this.era.blockPalette);
      this.gridVersion++;
      this.gridDirty = false;
      this.colorsDirty = true;
    }

    // 曲线缓存
    this.curves = this.network.ridges.map((r) => {
      const dense = this.denseMap.get(r.id) ?? r.points;
      return { ridge: r, dense, cum: cumulativeLengths(dense) };
    });

    // 坡度校核 + 穿越 + 缺口 + 覆盖
    this.reports = computeSegmentReports(this.canal);
    this.crossings = this.canal.points.length >= 2
      ? findCrossings(this.canal, this.curves, this.terrain, this.grid)
      : [];
    applyGaps(this.network.ridges, this.crossings);
    this.coverage = computeCoverage(this.grid, this.canal, this.source, this.crossings);

    // 选中丘块解析
    this.selectedBlockIndex = this.resolveSelectedBlock();

    // 丘块颜色（仅选中高亮；覆盖着色走独立半透明叠加层）
    if (this.colorsDirty) {
      paintBlockColors(this.blockMesh.geometry, this.grid, null, this.selectedBlockIndex, false);
      this.colorsDirty = false;
    }
    this.rebuildCoverageOverlay();

    // 田埂网格同步（签名变化才重建几何；材质高亮每帧同步）
    for (const ridge of this.network.ridges) {
      const sig = this.ridgeSignature(ridge);
      const mesh = this.ridgeMeshes.get(ridge.id)!;
      const mat = this.ridgeMats.get(ridge.id)!;
      if (this.ridgeSigs.get(ridge.id) !== sig) {
        const old = mesh.geometry;
        const geo = buildRidgeGeometry(ridge, this.terrain, this.denseMap.get(ridge.id));
        mesh.geometry = geo;
        old.dispose();
        (old as unknown as { disposeBoundsTree?: () => void }).disposeBoundsTree?.();
        this.ridgeSigs.set(ridge.id, sig);
      }
      const selected = this.selection?.kind === 'ridge' && this.selection.id === ridge.id;
      if (ridge.collision) {
        mat.color.setHex(0xc0392b);
        mat.emissive.setHex(0x5a0f08);
        mat.emissiveIntensity = 0.6;
      } else if (selected) {
        mat.color.setHex(this.era.ridgeColor);
        mat.emissive.setHex(0xffb020);
        mat.emissiveIntensity = 0.55;
      } else {
        mat.color.setHex(this.era.ridgeColor);
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }

    // 拖拽中的田埂做 BVH 相交校核
    if (this.drag?.type === 'ridge') {
      this.checkRidgeCollision(this.drag.ridgeId);
    }

    // 渠槽视图
    if (this.canalDirty) {
      this.clearGroup(this.canalViewGroup);
      const view: CanalView = buildCanalView(this.canal, this.reports);
      this.canalViewGroup.add(view.group);
      this.waterMaterials = view.waterMaterials;
      this.canalDirty = false;
    }

    // 水源视图
    if (this.sourceDirty) {
      this.clearGroup(this.sourceGroup);
      this.sourceRingMeshes = [];
      this.sourceRingMats = [];
      if (this.source) {
        const sv = buildSourceMarker(this.source);
        this.sourceGroup.add(sv.group);
        this.sourceRingMats = sv.pulseMats;
        sv.group.traverse((o) => {
          if ((o as THREE.Mesh).userData?.pulseRing) this.sourceRingMeshes.push(o as THREE.Mesh);
        });
      }
      this.sourceDirty = false;
    }

    // 跌水结构（按穿越签名重建，相邻簇合并为一个跌水）
    const csig = this.crossings
      .map((c) => `${c.ridgeId}:${c.point.x.toFixed(1)},${c.point.z.toFixed(1)}:${c.dropHeight.toFixed(2)}`)
      .join('|');
    if (csig !== this.crossingSig) {
      this.crossingSig = csig;
      this.clearGroup(this.structureGroup);
      this.fallMats = [];
      const clusters = clusterCrossings(this.crossings, 2.8);
      for (const cl of clusters) {
        const dv = buildDropView(cl);
        this.structureGroup.add(dv.group);
        this.fallMats.push(...dv.fallMats);
      }
    }

    // 手柄与标签
    this.rebuildHandles();
    this.rebuildLabels();

    // 水流动点
    this.updateFlowDots();

    this.emit();
  }

  private ridgeSignature(r: RidgeData): string {
    return [
      r.points.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(';'),
      r.width.toFixed(3),
      r.height.toFixed(3),
      r.bermRatio.toFixed(3),
      r.gaps.map((g) => `${g.s.toFixed(2)}:${g.half.toFixed(2)}`).join(','),
      r.collision ? 'C' : '',
      this.selection?.kind === 'ridge' && this.selection.id === r.id ? 'S' : '',
    ].join('|');
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length) {
      const ch = group.children[0];
      group.remove(ch);
      disposeObject(ch);
    }
  }

  private clearLabels(): void {
    while (this.labelGroup.children.length) {
      const ch = this.labelGroup.children[0] as CSS2DObject;
      this.labelGroup.remove(ch);
      ch.element?.remove();
    }
  }

  /** 灌溉覆盖半透明蓝色叠加层（仅覆盖丘块单元格，略高于丘块色面） */
  private gridVersion = 0;
  private rebuildCoverageOverlay(): void {
    const cov = this.coverage;
    if (!this.showCoverage || !cov) {
      if (this.coverageOverlay) this.coverageOverlay.visible = false;
      this.coverageOverlaySig = '';
      return;
    }
    const coveredBlocks = [...cov.covered].sort((a, b) => a - b).join(',');
    const sig = `${this.gridVersion}:${this.grid.res}|${coveredBlocks}`;
    if (sig === this.coverageOverlaySig && this.coverageOverlay) return;
    this.coverageOverlaySig = sig;

    const cells: number[] = [];
    for (let k = 0; k < this.grid.res * this.grid.res; k++) {
      const lab = this.grid.labels[k];
      if (lab >= 0 && cov.covered.has(lab)) cells.push(k);
    }
    if (cells.length === 0) {
      if (this.coverageOverlay) this.coverageOverlay.visible = false;
      return;
    }
    const { res, cell } = this.grid;
    const half = this.terrain.half;
    const n = cells.length;
    const positions = new Float32Array(n * 4 * 3);
    const indices = new Uint32Array(n * 6);
    cells.forEach((k, ci) => {
      const iz = (k / res) | 0;
      const ix = k % res;
      const x0 = -half + ix * cell;
      const x1 = x0 + cell;
      const z0 = -half + iz * cell;
      const z1 = z0 + cell;
      const corners: Array<[number, number]> = [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ];
      corners.forEach(([x, z], vi) => {
        const o = (ci * 4 + vi) * 3;
        positions[o] = x;
        positions[o + 1] = this.terrain.heightAt(x, z) + BLOCK_LIFT + 0.07;
        positions[o + 2] = z;
      });
      const b = ci * 4;
      const ii = ci * 6;
      indices[ii] = b;
      indices[ii + 1] = b + 2;
      indices[ii + 2] = b + 1;
      indices[ii + 3] = b;
      indices[ii + 4] = b + 3;
      indices[ii + 5] = b + 2;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    if (!this.coverageOverlay) {
      this.coverageOverlay = new THREE.Mesh(geo, this.coverageMat);
      this.coverageOverlay.renderOrder = 3;
      this.coverageOverlay.frustumCulled = false;
      this.scene.add(this.coverageOverlay);
    } else {
      const old = this.coverageOverlay.geometry;
      this.coverageOverlay.geometry = geo;
      old.dispose();
      this.coverageOverlay.visible = true;
    }
  }

  private rebuildHandles(): void {
    // 高亮线几何每次重建，先释放（手柄球体共享几何，不释放）
    this.handleGroup.children.forEach((ch) => {
      if ((ch as THREE.Line).isLine) (ch as THREE.Line).geometry.dispose();
    });
    this.handleGroup.clear();
    // 选中田埂的控制点 + 中线高亮
    if (this.selection?.kind === 'ridge') {
      const ridge = this.network.ridges.find((r) => r.id === (this.selection as { id: string }).id);
      if (ridge) {
        const dense = this.denseMap.get(ridge.id) ?? ridge.points;
        const linePts = dense.map((p) => new THREE.Vector3(p.x, this.terrain.heightAt(p.x, p.z) + ridge.height + 0.18, p.z));
        const lineGeo = new THREE.BufferGeometry().setFromPoints(linePts);
        const line = new THREE.Line(lineGeo, this.ridgeLineMat);
        line.userData.sharedGeo = false;
        this.handleGroup.add(line);
        ridge.points.forEach((p, i) => {
          const m = new THREE.Mesh(this.handleGeo, this.ridgeHandleMat);
          m.position.set(p.x, this.terrain.heightAt(p.x, p.z) + ridge.height + 0.28, p.z);
          m.userData = { kind: 'ridgeHandle', ridgeId: ridge.id, index: i };
          this.handleGroup.add(m);
        });
      }
    }
    // 水渠落点手柄（选中渠或绘制中）
    if (this.canal.points.length > 0 && (this.selection?.kind === 'canal' || this.mode === 'canal')) {
      this.canal.points.forEach((p, i) => {
        const m = new THREE.Mesh(this.handleGeo, this.canalHandleMat);
        m.scale.setScalar(0.8);
        m.position.set(p.x, p.y + 0.3, p.z);
        m.userData = { kind: 'canalHandle', index: i };
        this.handleGroup.add(m);
      });
    }
  }

  private rebuildLabels(): void {
    this.clearLabels();
    this.labelGroup.visible = this.showLabels;
    if (!this.showLabels) return;

    const add = (text: string, x: number, y: number, z: number, cls: string) => {
      const div = document.createElement('div');
      div.className = `scene-label ${cls}`;
      div.textContent = text;
      const obj = new CSS2DObject(div);
      obj.position.set(x, y, z);
      this.labelGroup.add(obj);
    };

    if (this.source) add('水源点', this.source.x, this.source.y + 4.8, this.source.z, 'lbl-source');

    if (this.selectedBlockIndex >= 0) {
      const blk = this.grid.blocks[this.selectedBlockIndex];
      if (blk) add(`${blk.id} · ${(blk.area / 666.67).toFixed(1)} 亩`, blk.centroid.x, blk.meanY + 2.0, blk.centroid.z, 'lbl-block');
    }

    const clusters = clusterCrossings(this.crossings, 2.8);
    clusters.forEach((cl, i) => {
      const c = cl[0];
      add(`跌水 ${i + 1}${cl.length > 1 ? ` ×${cl.length}` : ''}`, c.point.x, c.canalY + 2.6, c.point.z, 'lbl-drop');
    });

    for (const rep of this.reports) {
      if (rep.status === 'adverse') {
        const a = this.canal.points[rep.index];
        const b = this.canal.points[rep.index + 1];
        add(`逆坡 ${(rep.grade * 100).toFixed(1)}%`, (a.x + b.x) / 2, (a.y + b.y) / 2 + 2.4, (a.z + b.z) / 2, 'lbl-warn');
      } else if (rep.status === 'steep') {
        const a = this.canal.points[rep.index];
        const b = this.canal.points[rep.index + 1];
        add(`陡坡 ${(rep.grade * 100).toFixed(1)}%`, (a.x + b.x) / 2, (a.y + b.y) / 2 + 2.2, (a.z + b.z) / 2, 'lbl-warn-2');
      }
    }
  }

  private updateFlowDots(): void {
    const pts = this.canal.points;
    if (pts.length < 2) {
      this.flowDots.visible = false;
      return;
    }
    this.flowDots.visible = true;
    const cum = cumulativeLengths(pts);
    const total = cum[cum.length - 1] || 1;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const scl = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < FLOW_DOT_COUNT; i++) {
      const s = ((this.clock.elapsedTime * 7 + (i * total) / FLOW_DOT_COUNT) % total + total) % total;
      const arc = pointAtArc(pts, cum, s);
      const seg = arc.seg;
      const segLen = cum[seg + 1] - cum[seg] || 1e-6;
      const t = clamp((s - cum[seg]) / segLen, 0, 1);
      const y = pts[seg].y + (pts[seg + 1].y - pts[seg].y) * t + 0.22;
      m.compose(new THREE.Vector3(arc.p.x, y, arc.p.z), q, scl);
      this.flowDots.setMatrixAt(i, m);
    }
    this.flowDots.instanceMatrix.needsUpdate = true;
  }

  /* ---------------- 动画循环 ---------------- */

  private animate = (): void => {
    this.raf = requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;

    if (this.needsRefresh) {
      this.needsRefresh = false;
      this.refresh();
    }

    this.controls.update();
    this.updateCamTween(dt);

    // 水面警示脉动
    for (const mat of this.waterMaterials) {
      if (mat.userData.pulse) mat.emissiveIntensity = 0.45 + 0.4 * (0.5 + 0.5 * Math.sin(t * 7));
    }
    // 落水幕纹理流动
    for (const mat of this.fallMats) {
      const tex = mat.map as (THREE.Texture & { offset: THREE.Vector2 }) | null;
      if (tex && tex.wrapT === THREE.RepeatWrapping) tex.offset.y -= dt * 1.6;
    }
    // 水源脉冲环
    this.sourceRingMats.forEach((m, i) => {
      m.opacity = 0.3 + 0.28 * (0.5 + 0.5 * Math.sin(t * 3 + i));
    });
    for (const ring of this.sourceRingMeshes) {
      const k = 1 + 0.12 * Math.sin(t * 3);
      ring.scale.setScalar(k);
    }
    // 警示杆顶球脉动
    this.canalViewGroup.traverse((o) => {
      if ((o as THREE.Mesh).userData?.pulse) {
        const mesh = o as THREE.Mesh;
        const s = 1 + 0.25 * Math.sin(t * 7);
        mesh.scale.setScalar(s);
      }
    });

    this.labelRenderer.render(this.scene, this.camera);
    this.renderer.render(this.scene, this.camera);
  };

  private startCamTween(toPos: THREE.Vector3, toTgt: THREE.Vector3, dur: number): void {
    this.camTween = {
      t: 0,
      dur,
      fromPos: this.camera.position.clone(),
      toPos,
      fromTgt: this.controls.target.clone(),
      toTgt,
    };
  }

  private updateCamTween(dt: number): void {
    const tw = this.camTween;
    if (!tw) return;
    tw.t += dt;
    const k = Math.min(1, tw.t / tw.dur);
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    this.camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
    this.controls.target.lerpVectors(tw.fromTgt, tw.toTgt, e);
    if (k >= 1) this.camTween = null;
  }

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
  }

  /* ---------------- UI 快照 ---------------- */

  private buildUiState(): UiState {
    const selBlock = this.selectedBlockIndex >= 0 ? this.grid.blocks[this.selectedBlockIndex] : null;
    let selectedBlock: UiState['selectedBlock'] = null;
    if (selBlock && this.coverage) {
      const intake = intakeForBlock(this.coverage, selBlock.index, selBlock.centroid);
      selectedBlock = {
        ...selBlock,
        covered: this.coverage.covered.has(selBlock.index),
        intake,
      };
    }

    let selectedRidge: UiState['selectedRidge'] = null;
    if (this.selection?.kind === 'ridge') {
      const r = this.network.ridges.find((x) => x.id === (this.selection as { id: string }).id);
      if (r) {
        selectedRidge = {
          id: r.id,
          kind: r.kind,
          length: cumulativeLengths(r.points).pop() ?? 0,
          width: r.width,
          height: r.height,
          vertexCount: r.points.length,
          gapCount: r.gaps.length,
          collision: !!r.collision,
        };
      }
    }

    const adverseCount = this.reports.filter((r) => r.status === 'adverse').length;
    const steepCount = this.reports.filter((r) => r.status === 'steep').length;
    const warnings: string[] = [];
    for (const r of this.network.ridges) {
      if (r.collision) warnings.push(r.collisionText ?? `田埂 ${r.id} 相交`);
    }
    if (adverseCount > 0) warnings.push(`水渠有 ${adverseCount} 段逆坡，请拖动红色区段落点改线`);

    let hint = '';
    if (this.mode === 'source') hint = '【放置水源】在地形上点击，放下水源点（进水口）；随后自动进入绘渠模式。';
    else if (this.mode === 'canal') hint = '【绘制水渠】单击添加落点，或按住左键沿地形拖拽连续走线；落点经 BVH 射线吸附高程；双击 / 回车完成。右键平移，滚轮缩放。';
    else if (this.selection?.kind === 'ridge') hint = '【编辑田埂】拖拽橙色控制点或直接拖动田埂中线，两侧丘块实时重切；右侧面板可拉宽/收窄埂体，BVH 实时校核与相邻埂相交。';
    else if (this.selection?.kind === 'canal') hint = '【编辑水渠】拖拽青色落点可重新吸附高程，逆坡段会即时重算并消除红色；红色警示杆处即逆坡段。';
    else if (this.selection?.kind === 'block') hint = '【丘块详情】右侧显示该丘块进水口与灌溉覆盖范围；蓝色着色为灌溉覆盖丘块。';
    else hint = '左键旋转 · 右键平移 · 滚轮缩放；点击丘块查看灌溉，点击田埂编辑中线，或使用左侧工具放置水源 / 绘制水渠。';

    return {
      ready: true,
      eraId: this.eraId,
      mode: this.mode,
      eras: ERAS,
      contourSnap: this.contourSnap,
      showCoverage: this.showCoverage,
      showLabels: this.showLabels,
      globalRidgeWidth: this.globalWidth,
      selectionKind: this.selection ? this.selection.kind : null,
      selectedBlock,
      selectedRidge,
      canal: {
        exists: this.canal.points.length > 0,
        pointCount: this.canal.points.length,
        totalLength: cumulativeLengths(this.canal.points).pop() ?? 0,
        complete: this.canal.complete,
        reports: this.reports.map((r) => ({ ...r })),
        adverseCount,
        steepCount,
        crossingCount: this.crossings.length,
      },
      crossings: this.crossings.map((c) => ({
        id: c.id,
        ridgeId: c.ridgeId,
        ridgeKind: c.ridgeKind,
        x: c.point.x,
        z: c.point.z,
        dropHeight: c.dropHeight,
      })),
      coverage: this.coverage
        ? {
            coveredCount: this.coverage.covered.size,
            totalCount: this.grid.blocks.length,
            coveredArea: this.coverage.coveredArea,
            totalArea: this.coverage.totalArea,
            sourceBlockId: this.coverage.sourceBlock >= 0 ? this.grid.blocks[this.coverage.sourceBlock]?.id ?? null : null,
          }
        : { coveredCount: 0, totalCount: this.grid.blocks.length, coveredArea: 0, totalArea: 0, sourceBlockId: null },
      warnings,
      notice: this.notice,
      noticeId: this.noticeId,
      hint,
    };
  }
}

/* 线段上点的参数（用于判定交点是否位于段中部） */
function segParam(a: Vec2, b: Vec2, p: Vec2): number {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const len2 = abx * abx + abz * abz || 1e-12;
  return clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / len2, 0, 1);
}
