import { useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { create } from "zustand";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import type { PaneMinSize } from "../../stores/workspaceLayoutMetrics";
import type { WorkspaceLeafId, WorkspaceRenderBranch } from "../../stores/workspaceLayoutTree";
import {
  planSplitDrag,
  type SplitDragPlan,
  type SplitRatioUpdate,
} from "../../stores/workspaceSplitDrag";

/**
 * 拖拽期间嵌套分支的临时比例（按存储树路径）。
 *
 * 被拖分支自己的比例放在它的局部状态里；但为了让远处那一栏像素不动，还要同步改写
 * 若干嵌套分支——它们是别的组件实例，够不到对方的局部状态，所以经由这个小 store。
 * 各分支只订阅自己路径对应的那个数，拖拽时只有真正受影响的分支重渲。
 */
interface SplitDragPreviewState {
  ratios: Readonly<Record<string, number>>;
}

const EMPTY_RATIOS: Readonly<Record<string, number>> = {};

const useSplitDragPreviewStore = create<SplitDragPreviewState>()(() => ({ ratios: EMPTY_RATIOS }));

function pathKey(path: readonly number[]): string {
  return path.join(".");
}

function setPreview(updates: readonly SplitRatioUpdate[]): void {
  if (updates.length === 0) {
    clearPreview();
    return;
  }
  const ratios: Record<string, number> = {};
  for (const u of updates) ratios[pathKey(u.path)] = u.ratio;
  useSplitDragPreviewStore.setState({ ratios });
}

function clearPreview(): void {
  if (useSplitDragPreviewStore.getState().ratios === EMPTY_RATIOS) return;
  useSplitDragPreviewStore.setState({ ratios: EMPTY_RATIOS });
}

/** 别的分隔条正在拖动、并连带改写本分支时的临时比例；没有则为 null。 */
export function useSplitDragPreviewRatio(path: readonly number[]): number | null {
  const key = pathKey(path);
  return useSplitDragPreviewStore((s) => s.ratios[key] ?? null);
}

interface UseSplitDragOptions {
  node: WorkspaceRenderBranch;
  containerRef: RefObject<HTMLDivElement | null>;
  isRow: boolean;
  isVisible: (leafId: WorkspaceLeafId) => boolean;
  minSizeOf: (leafId: WorkspaceLeafId) => PaneMinSize;
}

/**
 * 分隔条拖拽：光标位置 → 比例（按最小尺寸夹取），并连带补偿嵌套分支，使不贴分隔条
 * 的各块像素不变（见 `planSplitDrag`）。
 *
 * 拖拽过程只写局部状态与预览 store，松手才一次性提交给布局 store：写布局 store 会让
 * 整棵工作区重渲并把布局序列化进偏好，按帧做会把界面拖卡。
 */
export function useSplitDrag({
  node,
  containerRef,
  isRow,
  isVisible,
  minSizeOf,
}: UseSplitDragOptions) {
  const [dragRatio, setDragRatio] = useState<number | null>(null);

  const onResizeStart = (event: ReactPointerEvent) => {
    event.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const total = isRow ? rect.width : rect.height;
    if (total <= 0) return;
    const origin = isRow ? rect.left : rect.top;
    const { setSplitRatio, setSplitRatios } = useWorkspaceLayoutStore.getState();
    const ctx = { isVisible, minSizeOf };
    let latest: SplitDragPlan | null = null;

    const onMove = (ev: PointerEvent) => {
      const offset = (isRow ? ev.clientX : ev.clientY) - origin;
      latest = planSplitDrag(node, total, offset / total, ctx);
      setDragRatio(latest.ratio);
      setPreview(latest.updates);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      // 提交与清除预览在同一事件里，React 会合批：不会先弹回旧比例再跳到新比例。
      // 没拖动过就不提交，免得白写一次偏好。
      if (latest !== null) {
        if (latest.updates.length === 0) setSplitRatio(node.path, latest.ratio);
        else setSplitRatios([{ path: node.path, ratio: latest.ratio }, ...latest.updates]);
      }
      setDragRatio(null);
      clearPreview();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return { dragRatio, onResizeStart };
}
