import { MINI_DIFF_LINE_HEIGHT } from "./constants";

function countLines(s: string): number {
  return s ? s.split(/\r\n|\r|\n/).length : 0;
}

/**
 * 行内 diff 的初始高度估算（px）：两侧行数之和（上界），用于挂载时先给一个接近终值
 * 的内容高度，减小 diff 计算完成后的布局跳动。实际高度由 `getContentHeight()` 校正。
 */
export function estimateMiniDiffHeight(original: string, modified: string): number {
  const lines = countLines(original) + countLines(modified);
  return Math.max(MINI_DIFF_LINE_HEIGHT, lines * MINI_DIFF_LINE_HEIGHT);
}

/**
 * 把 Monaco `getContentHeight()` 收到宿主高度上。
 *
 * 宿主高度一旦写回，`automaticLayout` / ResizeObserver / `onDidContentSizeChange`
 * 会再量一次，常常在 ±1px 间来回抖。整像素取整 + 1px 滞回，避免同步 `setState`
 * 打进 `Maximum update depth exceeded`。
 */
export function stabilizeMiniDiffHeight(prev: number, measured: number): number {
  const next = Math.max(MINI_DIFF_LINE_HEIGHT, Math.round(measured));
  return Math.abs(prev - next) <= 1 ? prev : next;
}

/** 按帧合并的高度刷新：`onDidUpdateDiff` / 内容尺寸变化可能一帧内连发多次。 */
export function heightScheduler(measure: () => void) {
  let raf = 0;
  return {
    schedule() {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        measure();
      });
    },
    cancel() {
      cancelAnimationFrame(raf);
    },
  };
}
