/**
 * 查找条是否进紧凑形态：看它所在容器（offsetParent，调用方给的 relative 容器）的宽度，
 * 窄于 OFFICE_FIND_COMPACT_BELOW_PX 就紧凑。容器尺寸变化（拖分栏、开关缩略图栏）时跟着变。
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import { OFFICE_FIND_COMPACT_BELOW_PX } from "./constants";

export function isOfficeFindCompact(containerWidth: number): boolean {
  return containerWidth > 0 && containerWidth < OFFICE_FIND_COMPACT_BELOW_PX;
}

export function useOfficeFindCompact(
  barRef: RefObject<HTMLElement | null>,
  active: boolean,
): boolean {
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!active || !bar) return;
    const container = (bar.offsetParent as HTMLElement | null) ?? bar.parentElement;
    if (!container) return;
    const update = () => setCompact(isOfficeFindCompact(container.getBoundingClientRect().width));
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, [active, barRef]);

  return compact;
}
