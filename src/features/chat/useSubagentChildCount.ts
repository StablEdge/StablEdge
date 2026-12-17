import { useEffect, useState } from "react";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";

/**
 * 删除确认框用（Q-286-6）：删掉这条对话会连带删除几个子代理对话（含子线程的子线程）。
 * `threadId` 为 `null` 时不查；还没查到或查询失败都按 0 处理，确认框就不显示这句提示。
 */
export function useSubagentChildCount(threadId: string | null): number {
  const [result, setResult] = useState<{ id: string; count: number } | null>(null);
  useEffect(() => {
    if (!threadId) return;
    let alive = true;
    invokeCmd(CMD.THREAD_SUBAGENT_CHILD_COUNT, { id: threadId }).then(
      (count) => {
        if (alive) setResult({ id: threadId, count });
      },
      () => {
        // 只影响提示文案，删除本身照常；失败不打扰用户。
      },
    );
    return () => {
      alive = false;
    };
  }, [threadId]);
  return result !== null && result.id === threadId ? result.count : 0;
}
