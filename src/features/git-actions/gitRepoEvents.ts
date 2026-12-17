/**
 * 订阅宿主 `git_repo_changed`（docs/events.md §2.22）：任一窗口的 Git 写操作结束后，
 * 若事件里的仓库根是本窗口已加载的仓库，就重拉 `git_status`，并通知冲突 / 提交面板按新状态重画。
 *
 * `reason` 只用于日志，不据此跳过刷新（事件文档约定）。
 */
import { useEffect } from "react";
import type { GitRepoChangedPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { useGitStore } from "../../stores/gitStore";
import { rootKey } from "./gitActionsNotice";

/** 事件里的根对应的本窗口已加载快照的成员根（按成员根或仓库根匹配）；不认识时为 null。 */
export function knownMemberRoot(root: string): string | null {
  const key = rootKey(root);
  const matched = Object.values(useGitStore.getState().byMember).find(
    (snapshot) =>
      rootKey(snapshot.memberRoot) === key ||
      (snapshot.repoRoot !== null && rootKey(snapshot.repoRoot) === key),
  );
  return matched?.memberRoot ?? null;
}

export function handleRepoChanged(payload: GitRepoChangedPayload): Promise<void> | undefined {
  const memberRoot = knownMemberRoot(payload.root);
  if (!memberRoot) return undefined;
  logger.debug(`[git-actions] git_repo_changed ${payload.reason}: ${payload.root}`);
  return useGitStore.getState().refresh(memberRoot);
}

/** 挂在状态栏上：窗口存活期间订阅一次。 */
export function useGitRepoChangedRefresh(): void {
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listenHostEvent(EVENT.HOST.GIT_REPO_CHANGED, (event) => {
      void handleRepoChanged(event.payload);
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((error: unknown) => logger.warn("[git-actions] 订阅 git_repo_changed 失败:", error));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
