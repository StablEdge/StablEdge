import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { ExternalTabDragSource } from "./tabDragContext";
import {
  hitTestTabBar,
  TAB_MERGE_CENTER_RATIO,
  TAB_MERGE_HOVER_MS,
  type TabInsertTarget,
  type TabReorderPlacement,
} from "./tabDropGeometry";

/** 指针移动超过该距离才进入拖拽，避免普通点击误触发重排。 */
const TAB_DRAG_THRESHOLD_PX = 6;
const ESCAPE_KEY = "Escape";

export interface TabMergeVerdict {
  ok: boolean;
  /** 调用方文案 key，ok=false 时用于提示原因。 */
  reasonKey?: string;
}

/** 合并悬停态：停留满阈值后才出现，交给调用方渲染提示条。 */
export interface TabMergeHover {
  sourceId: string;
  targetId: string;
  verdict: TabMergeVerdict;
  x: number;
  y: number;
}

export interface TabMergeOptions {
  canMerge: (sourceId: string, targetId: string) => TabMergeVerdict;
  onMergeDrop: (sourceId: string, targetId: string) => void;
  onMergeHover?: (hover: TabMergeHover | null) => void;
  /**
   * 结构上不可能合并的组合（如主对话标签作源、拖回自己所在的组）返回 false：
   * 该目标的中区按排序处理，不计时、不标红，松手照常重排。未传则所有目标都可进入合并态。
   */
  canStartMerge?: (sourceId: string, targetId: string) => boolean;
  hoverMs?: number;
  centerRatio?: number;
}

export interface TabPointerDragOptions {
  barId: string;
  enabled: boolean;
  merge?: TabMergeOptions;
  onReorder?: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  onTabBarDrop?: (
    dragId: string,
    targetBarId: string,
    targetId: string | null,
    placement: TabReorderPlacement,
  ) => void;
  onExternalDragMove?: (tabId: string, clientX: number, clientY: number) => void;
  onExternalDrop?: (tabId: string, clientX: number, clientY: number) => boolean;
  onExternalDragEnd?: () => void;
}

interface DragSession {
  id: string;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  width: number;
  dragging: boolean;
  /** 正在计时的合并候选。 */
  pendingMergeId: string | null;
  timer: ReturnType<typeof setTimeout> | null;
  merge: TabMergeHover | null;
  /** 标签栏之外的拖拽源（下拉行等）；标签本身拖动时为 null。 */
  source: ExternalTabDragSource | null;
  /** 外部源挂在 window 上的指针监听，结束时卸掉。 */
  detach: (() => void) | null;
}

/** 标签栏指针拖拽：阈值启动、插入线、合并中区悬停计时、Esc 取消。 */
export function useTabPointerDrag(opts: TabPointerDragOptions) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [insertTarget, setInsertTarget] = useState<TabInsertTarget | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [mergeHover, setMergeHover] = useState<TabMergeHover | null>(null);
  const [externalSource, setExternalSource] = useState<ExternalTabDragSource | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const publishMerge = (next: TabMergeHover | null) => {
    const drag = dragRef.current;
    if (drag) drag.merge = next;
    setMergeHover(next);
    optsRef.current.merge?.onMergeHover?.(next);
  };

  const clearMergeTimer = () => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.timer) clearTimeout(drag.timer);
    drag.timer = null;
    drag.pendingMergeId = null;
  };

  const reset = () => {
    clearMergeTimer();
    const drag = dragRef.current;
    if (drag?.merge) publishMerge(null);
    drag?.detach?.();
    optsRef.current.onExternalDragEnd?.();
    dragRef.current = null;
    setDraggingId(null);
    setInsertTarget(null);
    setDragPos(null);
    setExternalSource(null);
    if (drag?.source && drag.dragging) {
      drag.source.onEnd?.();
      // 外部源没有指针捕获，松手后的 click 落在别处：等这一轮事件派发完再放开点击。
      window.setTimeout(() => {
        suppressClickRef.current = false;
      });
    }
  };

  useEffect(() => {
    if (!draggingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ESCAPE_KEY) return;
      e.preventDefault();
      // 外部源（下拉行）拖动时 Esc 只取消拖拽，不顺带关掉它所在的下拉。
      if (dragRef.current?.source) e.stopPropagation();
      suppressClickRef.current = true;
      reset();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // reset 只读 ref，按拖拽会话挂一次即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draggingId]);

  useEffect(
    () => () => {
      clearMergeTimer();
      dragRef.current?.detach?.();
    },
    [],
  );

  /** 按命中结果维护合并候选：换目标即重新计时，离开中区即清除。 */
  const trackMerge = (drag: DragSession, mergeId: string | null, x: number, y: number) => {
    const merge = optsRef.current.merge;
    if (!merge || !mergeId) {
      clearMergeTimer();
      if (drag.merge) publishMerge(null);
      return;
    }
    if (drag.merge?.targetId === mergeId) {
      publishMerge({ ...drag.merge, x, y });
      return;
    }
    if (drag.pendingMergeId === mergeId) return;
    clearMergeTimer();
    if (drag.merge) publishMerge(null);
    drag.pendingMergeId = mergeId;
    drag.timer = setTimeout(() => {
      const live = dragRef.current;
      if (!live || live.pendingMergeId !== mergeId) return;
      live.timer = null;
      live.pendingMergeId = null;
      publishMerge({
        sourceId: live.id,
        targetId: mergeId,
        verdict: merge.canMerge(live.id, mergeId),
        x,
        y,
      });
    }, merge.hoverMs ?? TAB_MERGE_HOVER_MS);
  };

  const hitAt = (x: number, y: number) =>
    hitTestTabBar(
      x,
      y,
      optsRef.current.merge ? (optsRef.current.merge.centerRatio ?? TAB_MERGE_CENTER_RATIO) : 0,
    );

  const openSession = (
    e: PointerEvent<HTMLElement>,
    id: string,
    source: ExternalTabDragSource | null,
  ): DragSession => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      id,
      startX: e.clientX,
      startY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      dragging: false,
      pendingMergeId: null,
      timer: null,
      merge: null,
      source,
      detach: null,
    };
  };

  const start = (e: PointerEvent<HTMLDivElement>, id: string) => {
    if (!optsRef.current.enabled || e.button !== 0) return;
    if ((e.target as Element).closest("button")) return;
    e.preventDefault();
    dragRef.current = openSession(e, id, null);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  /** 指针移动：标签与外部源共用；返回是否已进入拖拽。 */
  const moveAt = (clientX: number, clientY: number): boolean => {
    const drag = dragRef.current;
    if (!optsRef.current.enabled || !drag) return false;
    const moved = Math.hypot(clientX - drag.startX, clientY - drag.startY);
    if (!drag.dragging && moved < TAB_DRAG_THRESHOLD_PX) return false;
    if (!drag.dragging) {
      drag.dragging = true;
      drag.source?.onStart?.();
    }
    setDraggingId(drag.id);
    setExternalSource(drag.source);
    setDragPos({ x: clientX - drag.offsetX, y: clientY - drag.offsetY });
    const hit = hitAt(clientX, clientY);
    setInsertTarget(hit?.target ?? null);
    const canStart = optsRef.current.merge?.canStartMerge;
    const mergeId =
      !drag.source &&
      hit?.zone === "merge" &&
      hit.target.barId === optsRef.current.barId &&
      hit.target.id !== null &&
      hit.target.id !== drag.id &&
      (!canStart || canStart(drag.id, hit.target.id))
        ? hit.target.id
        : null;
    trackMerge(drag, mergeId, clientX, clientY);
    // 标签栏内也上报，外部 hit-test 会清掉先前的分屏高亮。
    optsRef.current.onExternalDragMove?.(drag.id, clientX, clientY);
    return true;
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!optsRef.current.enabled || !dragRef.current) return;
    e.preventDefault();
    moveAt(e.clientX, e.clientY);
  };

  /** 外部源落在标签栏：只认本栏，交给源自己落位（如打开后排到插入线处）。 */
  const dropExternalOnBar = (source: ExternalTabDragSource, target: TabInsertTarget) => {
    if (target.barId !== optsRef.current.barId) return;
    source.onBarDrop?.(target.id, target.placement);
  };

  /** 松手：标签与外部源共用同一套落点判定。 */
  const endAt = (clientX: number, clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    suppressClickRef.current = drag.dragging;
    const o = optsRef.current;
    if (drag.dragging) {
      const merged = drag.merge;
      const target = merged ? null : (hitAt(clientX, clientY)?.target ?? null);
      if (merged) {
        // 不合法的合并落点只提示不执行，等同取消。
        if (merged.verdict.ok) o.merge?.onMergeDrop(drag.id, merged.targetId);
      } else if (target && drag.source) {
        dropExternalOnBar(drag.source, target);
      } else if (target) {
        if (o.onTabBarDrop) o.onTabBarDrop(drag.id, target.barId, target.id, target.placement);
        else if (target.id && target.id !== drag.id) {
          o.onReorder?.(drag.id, target.id, target.placement);
        }
      } else {
        // 标签条之外松手：交给外部（输入框引用 / 分屏 / 移入其他 pane）。
        const consumed = o.onExternalDrop?.(drag.id, clientX, clientY) ?? false;
        if (!consumed) drag.source?.onUnhandledDrop?.(clientX, clientY);
      }
    }
    reset();
  };

  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    endAt(e.clientX, e.clientY);
  };

  /**
   * 标签栏之外的拖拽源（下拉行）启动同一个拖拽会话。源元素可能在拖动中卸载（下拉收起），
   * 所以不用指针捕获，改在 window 上跟踪指针。
   */
  const beginDrag = (
    id: string,
    e: PointerEvent<HTMLElement>,
    source: ExternalTabDragSource,
  ): void => {
    if (!optsRef.current.enabled || e.button !== 0 || dragRef.current) return;
    const session = openSession(e, id, source);
    const onMove = (event: globalThis.PointerEvent) => {
      if (moveAt(event.clientX, event.clientY)) event.preventDefault();
    };
    const onUp = (event: globalThis.PointerEvent) => endAt(event.clientX, event.clientY);
    const onCancel = () => {
      suppressClickRef.current = session.dragging;
      reset();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    session.detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
    dragRef.current = session;
  };

  /** 点击前调用：拖拽或 Esc 取消后紧随的那次 click 要吞掉。 */
  const consumeSuppressedClick = (): boolean => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  };

  return {
    draggingId,
    insertTarget,
    dragPos,
    dragWidth: dragRef.current?.width,
    mergeHover,
    /** 外部源拖动中时它的影子外观。 */
    externalItem: externalSource?.item ?? null,
    handlers: { start, move, end },
    beginDrag,
    consumeSuppressedClick,
  };
}
