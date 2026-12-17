import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { DOCK_CHIP_MEASURE_SLACK, type DockChipKind } from "./constants";
import type { DockHostContextValue } from "./dockHostContext";
import { EMPTY_METRICS, type DockChipMetrics } from "./dockLayout";

const SEGMENT_SELECTOR = "[data-dock-segment]";

function same(a: DockChipMetrics, b: DockChipMetrics): boolean {
  return (
    a.action === b.action &&
    a.segments.length === b.segments.length &&
    a.segments.every((width, i) => width === b.segments[i] && a.secondary[i] === b.secondary[i])
  );
}

/**
 * 量胶囊各段的固有宽度（每段 flex:none，宽度不随胶囊伸缩变化）和快捷操作区宽度，报给宿主。
 * 每次渲染后都量一遍：文案、计数随时会变；没变就不报，避免来回渲染。
 * 泡泡打开时胶囊上不放快捷操作（在泡泡表头里），沿用上一次量到的宽度，布局不跳。
 */
export function useChipMetrics(
  kind: DockChipKind,
  host: DockHostContextValue | null,
  mainRef: RefObject<HTMLElement | null>,
  quickRef: RefObject<HTMLElement | null>,
  secondary: readonly boolean[],
): DockChipMetrics {
  const [metrics, setMetrics] = useState<DockChipMetrics>(EMPTY_METRICS);
  const lastRef = useRef<DockChipMetrics>(EMPTY_METRICS);
  const report = host?.report;

  // 故意不给依赖：每次渲染后都量；same() 挡住没变的结果，不会来回渲染。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const nodes = Array.from(main.querySelectorAll<HTMLElement>(SEGMENT_SELECTOR));
    const segments = nodes.map((node) =>
      node.offsetWidth > 0 ? node.offsetWidth + DOCK_CHIP_MEASURE_SLACK : 0,
    );
    const quick = quickRef.current;
    const action = quick ? quick.offsetWidth : lastRef.current.action;
    const next: DockChipMetrics = { segments, secondary: [...secondary], action };
    if (same(next, lastRef.current)) return;
    lastRef.current = next;
    setMetrics(next);
    report?.(kind, next);
  });

  return metrics;
}
