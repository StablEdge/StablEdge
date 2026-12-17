import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { WorkspaceTabGhost, WorkspaceTabView, type WorkspaceTabItem } from "./WorkspaceTabView";
import { useTabPointerDrag, type TabMergeOptions } from "./useTabPointerDrag";
import { TabBarDragContext } from "./tabDragContext";
import type { TabReorderPlacement } from "./tabDropGeometry";

export type { TabReorderPlacement, TabDropZone } from "./tabDropGeometry";
export type { WorkspaceTabItem, TabMergeMark } from "./WorkspaceTabView";
export type { TabMergeHover, TabMergeOptions, TabMergeVerdict } from "./useTabPointerDrag";
export type { ExternalTabDragSource, TabBarDragApi } from "./tabDragContext";

const SCROLL_THUMB_MIN_WIDTH_PX = 24;

/**
 * 把连续同组的标签包成一段（如主从胶囊）。keyOf 返回 null 的标签不分组；
 * render 拿到这一段已渲染好的标签节点，自行加外框和附加元素。
 */
export interface WorkspaceTabRunWrapper {
  keyOf: (tab: WorkspaceTabItem) => string | null;
  render: (key: string, tabs: WorkspaceTabItem[], children: ReactNode) => ReactNode;
}

interface WorkspaceTabBarProps {
  tabs: WorkspaceTabItem[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** 拖拽重排：把 dragId 移动到 targetId 前 / 后。未传则禁用拖拽。 */
  onReorder?: (dragId: string, targetId: string, placement: TabReorderPlacement) => void;
  /** 标签栏身份；编辑器用 paneId，支持跨标签栏并入。 */
  tabBarId?: string;
  /** 落在任意标签栏内时消费；targetId=null 表示追加到该栏空白末尾。 */
  onTabBarDrop?: (
    dragId: string,
    targetBarId: string,
    targetId: string | null,
    placement: TabReorderPlacement,
  ) => void;
  onDoubleClick?: (id: string) => void;
  closeTitle: string;
  rightActions?: ReactNode;
  /** 拖拽过程中落在标签条之外（如分屏 pane 主体）时上报光标位置，供外部高亮落点。 */
  onExternalDragMove?: (tabId: string, clientX: number, clientY: number) => void;
  /** 在标签条之外松手：外部决定是否消费（如触发分屏 / 移动到其他 pane）。 */
  onExternalDrop?: (tabId: string, clientX: number, clientY: number) => boolean;
  /** 拖拽结束（无论是否消费），用于外部清理落点高亮。 */
  onExternalDragEnd?: () => void;
  /** 标签右键：由调用方在指针位置弹出菜单。 */
  onTabContextMenu?: (id: string, anchor: { x: number; y: number }) => void;
  /** 点击固定标签上的图钉。 */
  onUnpin?: (id: string) => void;
  unpinTitle?: string;
  /**
   * 可选的「拖到标签中区合并」：中区停留满阈值后进入合并态，目标标签按 canMerge 标记，
   * 松手调 onMergeDrop；Esc 取消整次拖拽。未传则只有排序。
   */
  merge?: TabMergeOptions;
  /** 可选的分段包裹（胶囊）。 */
  tabRunWrapper?: WorkspaceTabRunWrapper;
}

interface TabRun {
  key: string | null;
  tabs: WorkspaceTabItem[];
}

function splitRuns(tabs: WorkspaceTabItem[], wrapper?: WorkspaceTabRunWrapper): TabRun[] {
  if (!wrapper) return [{ key: null, tabs }];
  const runs: TabRun[] = [];
  for (const tab of tabs) {
    const key = wrapper.keyOf(tab);
    const last = runs[runs.length - 1];
    if (last && key !== null && last.key === key) last.tabs.push(tab);
    else runs.push({ key, tabs: [tab] });
  }
  return runs;
}

export function WorkspaceTabBar({
  tabs,
  onSelect,
  onClose,
  onReorder,
  tabBarId,
  onTabBarDrop,
  onDoubleClick,
  closeTitle,
  rightActions,
  onExternalDragMove,
  onExternalDrop,
  onExternalDragEnd,
  onTabContextMenu,
  onUnpin,
  unpinTitle,
  merge,
  tabRunWrapper,
}: WorkspaceTabBarProps) {
  const resolvedTabBarId = tabBarId ?? "workspace-tabs";
  const drag = useTabPointerDrag({
    barId: resolvedTabBarId,
    enabled: !!onReorder || !!onTabBarDrop || !!onExternalDrop || !!merge,
    merge,
    onReorder,
    onTabBarDrop,
    onExternalDragMove,
    onExternalDrop,
    onExternalDragEnd,
  });
  const [scrollMetrics, setScrollMetrics] = useState({
    scrollLeft: 0,
    clientWidth: 0,
    scrollWidth: 0,
  });
  const [scrollActive, setScrollActive] = useState(false);
  const tabListRef = useRef<HTMLDivElement>(null);
  const scrollTrackRef = useRef<HTMLDivElement>(null);
  const scrollDragRef = useRef<{
    pointerId: number;
    offsetX: number;
    captureTarget: HTMLDivElement;
  } | null>(null);

  const updateScrollMetrics = () => {
    const el = tabListRef.current;
    if (!el) return;
    const next = {
      scrollLeft: el.scrollLeft,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    };
    setScrollMetrics((current) =>
      current.scrollLeft === next.scrollLeft &&
      current.clientWidth === next.clientWidth &&
      current.scrollWidth === next.scrollWidth
        ? current
        : next,
    );
  };

  useEffect(() => {
    const el = tabListRef.current;
    if (!el) return;
    updateScrollMetrics();
    const observer = new ResizeObserver(updateScrollMetrics);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tabs.length, rightActions]);

  const seekFromScrollTrack = (clientX: number, offsetX: number) => {
    const scrollBox = tabListRef.current;
    const track = scrollTrackRef.current;
    if (!scrollBox || !track) return;
    const trackRect = track.getBoundingClientRect();
    const maxScrollLeft = Math.max(0, scrollBox.scrollWidth - scrollBox.clientWidth);
    const liveThumbWidth = Math.min(
      trackRect.width,
      Math.max(
        SCROLL_THUMB_MIN_WIDTH_PX,
        (scrollBox.clientWidth / scrollBox.scrollWidth) * trackRect.width,
      ),
    );
    const usableTrack = Math.max(0, trackRect.width - liveThumbWidth);
    if (usableTrack === 0 || maxScrollLeft === 0) {
      scrollBox.scrollLeft = 0;
      updateScrollMetrics();
      return;
    }
    const trackX = Math.max(0, Math.min(usableTrack, clientX - trackRect.left - offsetX));
    scrollBox.scrollLeft = (trackX / usableTrack) * maxScrollLeft;
    updateScrollMetrics();
  };

  const finishScrollDrag = (pointerId: number, releaseCapture: boolean) => {
    const current = scrollDragRef.current;
    if (!current || current.pointerId !== pointerId) return;
    scrollDragRef.current = null;
    setScrollActive(false);
    if (releaseCapture && current.captureTarget.hasPointerCapture?.(pointerId)) {
      current.captureTarget.releasePointerCapture(pointerId);
    }
  };

  const { draggingId, insertTarget, dragPos, mergeHover } = drag;
  const draggingTab = drag.externalItem ?? tabs.find((t) => t.id === draggingId);
  const hasHorizontalOverflow = scrollMetrics.scrollWidth > scrollMetrics.clientWidth + 1;
  const scrollableWidth = Math.max(1, scrollMetrics.scrollWidth - scrollMetrics.clientWidth);
  const thumbWidth = hasHorizontalOverflow
    ? Math.min(
        scrollMetrics.clientWidth,
        Math.max(
          SCROLL_THUMB_MIN_WIDTH_PX,
          (scrollMetrics.clientWidth / scrollMetrics.scrollWidth) * scrollMetrics.clientWidth,
        ),
      )
    : 0;
  const thumbLeft = hasHorizontalOverflow
    ? (scrollMetrics.scrollLeft / scrollableWidth) *
      Math.max(0, scrollMetrics.clientWidth - thumbWidth)
    : 0;

  const renderTab = (tab: WorkspaceTabItem) => (
    <WorkspaceTabView
      key={tab.id}
      tab={tab}
      dragging={draggingId === tab.id}
      mergeMark={mergeHover?.targetId === tab.id ? (mergeHover.verdict.ok ? "ok" : "bad") : null}
      closeTitle={closeTitle}
      unpinTitle={unpinTitle}
      onClick={() => {
        if (drag.consumeSuppressedClick()) return;
        onSelect(tab.id);
      }}
      onDoubleClick={() => onDoubleClick?.(tab.id)}
      onClose={() => onClose(tab.id)}
      onUnpin={() => onUnpin?.(tab.id)}
      onContextMenu={onTabContextMenu ? (anchor) => onTabContextMenu(tab.id, anchor) : undefined}
      onPointerDown={(e) => drag.handlers.start(e, tab.id)}
      onPointerMove={drag.handlers.move}
      onPointerUp={drag.handlers.end}
    />
  );

  return (
    <WorkspaceHeader
      data-workspace-tab-bar
      data-workspace-tab-bar-id={resolvedTabBarId}
      className="group/tabScroller"
      rightActions={rightActions}
    >
      <div
        ref={tabListRef}
        onScroll={updateScrollMetrics}
        onWheel={(e) => {
          const el = tabListRef.current;
          if (!el || !hasHorizontalOverflow) return;
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          if (delta === 0) return;
          e.preventDefault();
          el.scrollLeft += delta;
          updateScrollMetrics();
        }}
        className="sd-workspaceTabScroller flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        <TabBarDragContext.Provider
          value={{
            beginDrag: drag.beginDrag,
            consumeSuppressedClick: drag.consumeSuppressedClick,
          }}
        >
          {splitRuns(tabs, tabRunWrapper).map((run, index) =>
            run.key !== null && tabRunWrapper ? (
              <Fragment key={`run:${run.key}`}>
                {tabRunWrapper.render(run.key, run.tabs, run.tabs.map(renderTab))}
              </Fragment>
            ) : (
              <Fragment key={`plain:${run.tabs[0]?.id ?? index}`}>
                {run.tabs.map(renderTab)}
              </Fragment>
            ),
          )}
        </TabBarDragContext.Provider>
      </div>
      {hasHorizontalOverflow && (
        <div
          ref={scrollTrackRef}
          aria-hidden="true"
          data-workspace-tab-scroll-track
          className={`absolute bottom-0 left-2 cursor-pointer touch-none transition-[height,opacity] duration-150 ${
            scrollActive ? "h-3 opacity-100" : "h-2 opacity-0 group-hover/tabScroller:opacity-100"
          }`}
          style={{ width: scrollMetrics.clientWidth }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            const track = scrollTrackRef.current;
            if (!track) return;
            const target = event.target as HTMLElement;
            const thumb = target.closest<HTMLElement>("[data-workspace-tab-scroll-thumb]");
            const thumbRect = thumb?.getBoundingClientRect();
            const offsetX = thumbRect ? event.clientX - thumbRect.left : thumbWidth / 2;
            scrollDragRef.current = {
              pointerId: event.pointerId,
              offsetX,
              captureTarget: track,
            };
            setScrollActive(true);
            track.setPointerCapture?.(event.pointerId);
            seekFromScrollTrack(event.clientX, offsetX);
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerMove={(event) => {
            const current = scrollDragRef.current;
            if (current?.pointerId === event.pointerId) {
              seekFromScrollTrack(event.clientX, current.offsetX);
              event.preventDefault();
            }
          }}
          onPointerUp={(event) => finishScrollDrag(event.pointerId, true)}
          onPointerCancel={(event) => finishScrollDrag(event.pointerId, true)}
          onLostPointerCapture={(event) => finishScrollDrag(event.pointerId, false)}
        >
          <div
            className={`absolute inset-x-0 bottom-0 rounded-full bg-black/5 transition-[height] duration-150 dark:bg-white/5 ${
              scrollActive ? "h-[7px]" : "h-[3px]"
            }`}
          >
            <div
              data-workspace-tab-scroll-thumb
              className={`h-full rounded-full bg-black/25 transition-[height] duration-150 dark:bg-white/30 ${
                scrollActive ? "cursor-grabbing" : "cursor-grab"
              }`}
              style={{
                width: thumbWidth,
                transform: `translateX(${thumbLeft}px)`,
              }}
            />
          </div>
        </div>
      )}
      {draggingId &&
        dragPos &&
        draggingTab &&
        createPortal(
          <WorkspaceTabGhost
            tab={draggingTab}
            x={dragPos.x}
            y={dragPos.y}
            width={drag.dragWidth}
          />,
          document.body,
        )}
      {draggingId &&
        insertTarget &&
        !mergeHover &&
        createPortal(
          <span
            aria-hidden="true"
            className="fixed z-50 w-0.5 rounded-full bg-brand-500 shadow-[0_0_0_1px_var(--surface)]"
            style={{
              left: insertTarget.line.x,
              top: insertTarget.line.top,
              height: Math.max(4, insertTarget.line.bottom - insertTarget.line.top),
            }}
          />,
          document.body,
        )}
    </WorkspaceHeader>
  );
}
