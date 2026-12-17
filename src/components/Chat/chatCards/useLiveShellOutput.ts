import { useEffect, useState } from "react";
import { invokeCmd } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import type { LiveSegment } from "../../../generated/commands";

/** 单次长轮询等待；宿主上限为 2000ms。 */
const LIVE_WAIT_MS = 1000;
/** 缓冲还没登记（命令在等审批 / 尚未启动）时的重试间隔。 */
const LIVE_PENDING_RETRY_MS = 500;
const LIVE_ERROR_RETRY_MS = 1000;
/** 卡片里只保留最近这么多字符，完整输出以命令结束后的工具结果为准。 */
const LIVE_KEEP_CHARS = 64 * 1024;

function keepTail(segments: LiveSegment[]): LiveSegment[] {
  let total = 0;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    total += segments[i].text.length;
    if (total > LIVE_KEEP_CHARS) return segments.slice(i + 1);
  }
  return segments;
}

/**
 * 拉取 agent oneshot 命令执行期间的实时输出（宿主按工具调用 id 缓冲）。
 *
 * 只在 `active` 时轮询；命令结束（`done`）后停止。工具结果到达后调用方应改用正式
 * 结果显示——这里的缓冲有上限，且只覆盖本机执行（SSH 远程命令没有实时输出）。
 */
export function useLiveShellOutput(liveId: string | undefined, active: boolean): LiveSegment[] {
  const [segments, setSegments] = useState<LiveSegment[]>([]);

  useEffect(() => {
    if (!liveId || !active) return undefined;
    let stopped = false;
    let cursor = 0;
    let timer: number | undefined;
    const pump = async () => {
      if (stopped) return;
      let delay = 0;
      try {
        const chunk = await invokeCmd(CMD.TERMINAL_LIVE_OUTPUT_READ, {
          liveId,
          fromCursor: cursor,
          waitMs: LIVE_WAIT_MS,
        });
        if (stopped) return;
        if (!chunk.found) {
          delay = LIVE_PENDING_RETRY_MS;
        } else {
          if (chunk.segments.length > 0) {
            setSegments((prev) => keepTail([...prev, ...chunk.segments]));
          }
          cursor = chunk.cursor;
          if (chunk.done) return;
        }
      } catch {
        delay = LIVE_ERROR_RETRY_MS;
      }
      if (!stopped) timer = window.setTimeout(() => void pump(), delay);
    };
    void pump();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [liveId, active]);

  return segments;
}
