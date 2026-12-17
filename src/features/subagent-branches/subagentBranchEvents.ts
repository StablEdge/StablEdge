/**
 * 订阅宿主 `sandbox_branches_changed`（docs/events.md §2.25）：主 Agent 建 / 删 / 合并 / 应用分支，
 * 或可写子代理结束把改动提交到分支后，若本窗口加载过该对话的分支列表，就重拉一次。
 * 没加载过的对话不拉——打开它时卡片自己会拉。
 */
import { useEffect } from "react";
import type { SandboxBranchesChangedPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useSubagentBranchStore } from "./subagentBranchStore";

export function handleBranchesChanged(payload: SandboxBranchesChangedPayload): boolean {
  const store = useSubagentBranchStore.getState();
  if (!(payload.thread_id in store.branchesByThread)) return false;
  store.scheduleRefresh(payload.thread_id);
  return true;
}

/** 挂在应用布局上：窗口存活期间订阅一次。 */
export function useSandboxBranchesChangedRefresh(): void {
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listenHostEvent(EVENT.HOST.SANDBOX_BRANCHES_CHANGED, (event) => {
      handleBranchesChanged(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) =>
        logger.warn("[subagent-branches] 订阅 sandbox_branches_changed 失败:", error),
      );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
