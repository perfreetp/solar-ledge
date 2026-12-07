// 领域模型类型定义 —— 丘块 / 田埂 / 水渠 / 年代版本

export interface Vec2 {
  x: number;
  z: number;
}

export type ToolMode = 'select' | 'source' | 'canal';

export type SelectionKind = 'block' | 'ridge' | 'canal' | null;

/** 年代耕作制度预设：决定初始丘块切分密度与田埂断面 */
export interface EraPreset {
  id: string;
  year: string;
  name: string;
  desc: string;
  /** 相邻等高线田埂的高程间距 (m) —— 决定梯田条带宽度 */
  contourInterval: number;
  /** 沿等高线方向相邻交叉田埂的弧长间距 (m) —— 决定丘块长度 */
  plotSpacing: number;
  /** 田埂埂顶宽度 (m) */
  ridgeWidth: number;
  /** 埂顶相对地面的高度 (m) */
  ridgeHeight: number;
  /** 埂坡水平/竖直比 (坡比) */
  bermRatio: number;
  /** 田埂颜色 */
  ridgeColor: number;
  /** 丘块配色（作物/裸地/水田的示意色板） */
  blockPalette: number[];
  /** UI 主题色 */
  accent: string;
}

export interface RidgeGap {
  /** 缺口中心在田埂中线上的弧长位置 (m) */
  s: number;
  /** 缺口半宽 (m) */
  half: number;
}

export interface RidgeData {
  id: string;
  kind: 'contour' | 'cross';
  /** 等高线级别高程（交叉埂为其上端等高线高程） */
  level: number;
  /** 下端连接的等高线高程（仅交叉埂） */
  levelLow?: number;
  /** 中线控制点（x/z），可拖拽编辑 */
  points: Vec2[];
  width: number;
  height: number;
  bermRatio: number;
  /** 水渠穿越处自动开出的缺口 */
  gaps: RidgeGap[];
  /** BVH 相交校核结果 */
  collision?: boolean;
  collisionText?: string;
}

export interface CanalPoint extends Vec2 {
  /** 落点高程（BVH 射线吸附到地形 / 等高线） */
  y: number;
}

export interface CanalData {
  points: CanalPoint[];
  complete: boolean;
  contourSnap: boolean;
}

export type SegmentStatus = 'ok' | 'adverse' | 'steep';

export interface SegmentReport {
  index: number;
  length: number;
  rise: number;
  grade: number;
  status: SegmentStatus;
}

export interface CrossingInfo {
  id: string;
  canalSeg: number;
  ridgeId: string;
  ridgeKind: 'contour' | 'cross';
  point: Vec2;
  /** 水渠段内参数 0..1 */
  t: number;
  canalY: number;
  /** 交叉点在田埂中线上的弧长 */
  ridgeS: number;
  ridgeTopY: number;
  dropHeight: number;
  /** 田埂两侧相邻丘块（分区索引，-1 未知） */
  blockA: number;
  blockB: number;
  /** 水流方向（水渠段方向）单位向量 */
  flow: Vec2;
}

export interface IntakeInfo {
  x: number;
  z: number;
  y: number;
  label: string;
}

export interface BlockInfo {
  index: number;
  id: string;
  cellCount: number;
  area: number;
  centroid: Vec2;
  meanY: number;
  color: string;
  covered: boolean;
  intake: IntakeInfo | null;
}

export interface CoverageState {
  covered: Set<number>;
  intakeByBlock: Map<number, IntakeInfo>;
  totalArea: number;
  coveredArea: number;
  sourceBlock: number;
}

/** 提供给 React 的可序列化 UI 快照 */
export interface UiState {
  ready: boolean;
  eraId: string;
  mode: ToolMode;
  eras: EraPreset[];
  contourSnap: boolean;
  showCoverage: boolean;
  showLabels: boolean;
  globalRidgeWidth: number;
  selectionKind: SelectionKind;
  selectedBlock: BlockInfo | null;
  selectedRidge: {
    id: string;
    kind: 'contour' | 'cross';
    length: number;
    width: number;
    height: number;
    vertexCount: number;
    gapCount: number;
    collision: boolean;
  } | null;
  canal: {
    exists: boolean;
    pointCount: number;
    totalLength: number;
    complete: boolean;
    reports: SegmentReport[];
    adverseCount: number;
    steepCount: number;
    crossingCount: number;
  };
  crossings: Array<{
    id: string;
    ridgeId: string;
    ridgeKind: string;
    x: number;
    z: number;
    dropHeight: number;
  }>;
  coverage: {
    coveredCount: number;
    totalCount: number;
    coveredArea: number;
    totalArea: number;
    sourceBlockId: string | null;
  };
  warnings: string[];
  notice: string;
  noticeId: number;
  hint: string;
}
