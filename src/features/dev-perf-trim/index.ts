import { DEV_PERF_TRIM_INTERVAL_MS } from "./constants";

/**
 * 开发期定时清空 performance measures 缓冲。
 *
 * 为什么：React 19.2 开发版的 Performance Tracks 每次组件渲染都会
 * `performance.measure(..., { detail: props 差异 })`，条目一直留在浏览器 user timing 缓冲里、
 * 从不清理，dev 界面进程因此边用边涨到数 GB。React 开发版只打 measure、不打 mark，所以只清 measures。
 * DevTools 录性能是录制期间实时抓取的，清缓冲不影响已经录到的轨迹。
 * 现在开发期默认整个关掉性能轨道（disableReactPerfTracksEarly.ts），本定时器保留作兜底：
 * 设 VITE_REACT_PERF_TRACKS=1 重新打开轨道时条目照样堆积，其他库打的 measure 也靠它清。
 * 生产包用 react-dom 生产版，没有这些条目；入口只在 `import.meta.env.DEV` 下调用，生产构建会摇掉本模块。
 *
 * 返回停止函数；不挂载时返回 null。
 */
export function installDevPerfTrim(isDev: boolean = import.meta.env.DEV): (() => void) | null {
  if (!isDev || typeof performance === "undefined") return null;
  if (typeof performance.clearMeasures !== "function") return null;
  const timer = setInterval(() => performance.clearMeasures(), DEV_PERF_TRIM_INTERVAL_MS);
  return () => clearInterval(timer);
}
