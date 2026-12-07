// 安装 three-mesh-bvh：为 BufferGeometry 提供 computeBoundsTree，
// 并把 Mesh.raycast 替换为 BVH 加速版本（地形拾取 / 田埂拾取均走 BVH）。
import * as THREE from 'three';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

let patched = false;

export function setupBVH(): void {
  if (patched) return;
  patched = true;
  const proto = THREE.BufferGeometry.prototype as unknown as Record<string, unknown>;
  proto.computeBoundsTree = computeBoundsTree;
  proto.disposeBoundsTree = disposeBoundsTree;
  (THREE.Mesh.prototype as unknown as { raycast: unknown }).raycast = acceleratedRaycast;
}

/** 为几何构建 BVH（失败时静默回退到普通射线检测） */
export function ensureBVH(geo: THREE.BufferGeometry): void {
  try {
    if (!(geo as unknown as { boundsTree?: unknown }).boundsTree) {
      (geo as unknown as { computeBoundsTree: () => void }).computeBoundsTree();
    }
  } catch {
    /* BVH 不可用时 three 自带射线检测仍可工作 */
  }
}

export function getBVH(geo: THREE.BufferGeometry) {
  return (geo as unknown as { boundsTree?: import('three-mesh-bvh').MeshBVH }).boundsTree;
}

export { THREE };
