/**
 * 把一条 Long Animation Frames（`long-animation-frame`）记录压成一行「这一帧是谁占的」，
 * 随心跳带给宿主。现场出过单次 24 秒的卡顿，光有长任务时长分不出是脚本、GC 还是布局：
 * - 脚本合计接近帧长：看 top 是哪个入口（定时器 / 事件 / Promise 回调）、哪个函数、哪个文件哪个位置；
 * - 脚本合计远小于帧长，layout 也小：多半是 GC 停顿；
 * - layout 大：样式 / 布局（大 DOM 一次性挂载、强制同步布局）。
 *
 * WebView2（Chromium 123+）支持；不支持的运行时心跳里这一项为 null。
 */

/** 与宿主 `MAX_TOP_CHARS` 一致，超出的部分宿主也会再截。 */
export const LONG_FRAME_SOURCE_MAX_CHARS = 200;

/** `PerformanceScriptTiming` 里用到的字段（lib.dom 尚未收录，按 unknown 读取再缩窄）。 */
interface ScriptTimingLike {
  duration: number;
  invoker: string;
  invokerType: string;
  sourceURL: string;
  sourceFunctionName: string;
  sourceCharPosition: number;
}

export interface LongFrameLike {
  startTime: number;
  duration: number;
  styleAndLayoutStart?: number;
  scripts?: unknown;
}

function asScriptTiming(value: unknown): ScriptTimingLike | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.duration !== "number") return null;
  const str = (key: string) => (typeof v[key] === "string" ? (v[key] as string) : "");
  return {
    duration: v.duration,
    invoker: str("invoker"),
    invokerType: str("invokerType"),
    sourceURL: str("sourceURL"),
    sourceFunctionName: str("sourceFunctionName"),
    sourceCharPosition: typeof v.sourceCharPosition === "number" ? v.sourceCharPosition : -1,
  };
}

/** 只留文件名（去掉协议、主机、目录与查询串），避免把本机路径带进日志。 */
function fileName(url: string): string {
  if (!url) return "?";
  const noQuery = url.split(/[?#]/, 1)[0];
  const last = noQuery.split("/").pop();
  return last || "?";
}

export function describeLongFrame(frame: LongFrameLike): string {
  const scripts = Array.isArray(frame.scripts)
    ? frame.scripts.map(asScriptTiming).filter((s): s is ScriptTimingLike => s !== null)
    : [];
  const scriptMs = scripts.reduce((sum, s) => sum + s.duration, 0);
  const end = frame.startTime + frame.duration;
  const layoutMs =
    frame.styleAndLayoutStart && frame.styleAndLayoutStart > 0
      ? Math.max(0, end - frame.styleAndLayoutStart)
      : 0;
  let text = `${Math.round(frame.duration)}ms script=${Math.round(scriptMs)}ms layout=${Math.round(layoutMs)}ms`;
  const top = scripts.reduce<ScriptTimingLike | null>(
    (best, s) => (!best || s.duration > best.duration ? s : best),
    null,
  );
  if (top) {
    const fn = top.sourceFunctionName || "(anonymous)";
    const pos = top.sourceCharPosition >= 0 ? `:${top.sourceCharPosition}` : "";
    text += ` top=${top.invokerType}:${top.invoker} ${fn}@${fileName(top.sourceURL)}${pos} ${Math.round(top.duration)}ms`;
  }
  return text.length > LONG_FRAME_SOURCE_MAX_CHARS
    ? text.slice(0, LONG_FRAME_SOURCE_MAX_CHARS)
    : text;
}
