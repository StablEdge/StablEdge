import { useEffect } from "react";
import type { EditChange } from "../../../generated/commands";
import { useChatStore } from "../../../stores/chatStore";
import { editChangeForPath, useEditChangesStore } from "../../../stores/editChangesStore";
import { useGitStore } from "../../../stores/gitStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";
import { EDIT_ORIGIN, SHORT_THREAD_ID_LEN, type EditOrigin } from "./constants";
import { pendingEditKey, usePendingEditOwnersStore } from "./pendingEditOwnersStore";
import { pendingPathSignal } from "./pendingPathSignal";

/** 编辑器里一个文件的待审改动归属，决定对照基线与保留 / 撤销用哪个对话。 */
export interface PendingEditTarget {
  origin: EditOrigin;
  /** 保留 / 撤销 / diff 用的 thread（别的对话时是它的 id 或子代理作用域 id）；没有改动时为 null。 */
  threadId: string | null;
  change: EditChange | undefined;
  /** 别的对话时用于提示的名字：对话标题，拿不到时为短 id。 */
  ownerLabel: string | null;
  /** 「跳到该对话」的目标（子代理作用域时为派出它的对话）。 */
  switchThreadId: string | null;
  /** 跨对话查找还没回来：此时不下「不在任何对话里」的结论。 */
  loading: boolean;
}

const NONE_TARGET: PendingEditTarget = {
  origin: EDIT_ORIGIN.NONE,
  threadId: null,
  change: undefined,
  ownerLabel: null,
  switchThreadId: null,
  loading: false,
};

/** 当前对话所属项目；对话还没落进列表时退回当前激活的项目。 */
function useCurrentWorkspaceUuid(threadId: string | null): string | null {
  const threadWorkspace = useChatStore((s) => {
    const thread = threadId ? s.threads.find((t) => t.id === threadId) : undefined;
    return thread ? (thread.workspaceUuid ?? null) : undefined;
  });
  const activeWorkspace = useWorkspaceStore((s) => s.state?.active_workspace?.uuid ?? null);
  return threadWorkspace === undefined ? activeWorkspace : threadWorkspace;
}

/**
 * 找出 `path` 的待审改动挂在谁名下：先看当前对话，没有再问宿主本项目别的对话。
 *
 * 跨对话结果只在与本文件相关的变化时重查：切换文件 / 对话、本文件在各对话改动列表里的
 * 有无或版本变化、本文件所在仓库的 git 快照刷新（不在任何仓库里、没有快照的文件退回看全局 git
 * 代次，后台对话写进来的改动随 git 刷新出现）。别的文件、别的仓库的刷新不重查；重查本身又受
 * 缓存有效期约束（见 `pendingEditOwnersStore`）。保留 / 撤销之后由那边让缓存失效，提示条随之消失。
 */
export function usePendingEditTarget(
  path: string | null,
  threadId: string | null,
): PendingEditTarget {
  const own = useEditChangesStore((s) => (path ? editChangeForPath(s, threadId, path) : undefined));
  const pathSignal = useEditChangesStore((s) =>
    path ? pendingPathSignal(s.changesByThread, path) : "",
  );
  const repoVersion = useGitStore((s) => s.snapshotForPath(path)?.version ?? s.version);
  const workspaceUuid = useCurrentWorkspaceUuid(threadId);
  const key = path ? pendingEditKey(workspaceUuid, path) : null;
  const lookup = usePendingEditOwnersStore((s) => (key ? s.byKey[key] : undefined));
  const owner = lookup?.owners[0];
  const switchThreadId = owner ? (owner.parentThreadId ?? owner.threadId) : null;
  const ownerTitle = useChatStore(
    (s) => s.threads.find((t) => t.id === switchThreadId)?.title ?? null,
  );
  const needsLookup = !!path && !own;

  useEffect(() => {
    if (!needsLookup || !path) return;
    void usePendingEditOwnersStore.getState().lookup(workspaceUuid, path);
  }, [needsLookup, path, threadId, workspaceUuid, pathSignal, repoVersion]);

  if (!path) return NONE_TARGET;
  if (own) {
    return {
      origin: EDIT_ORIGIN.CURRENT,
      threadId,
      change: own,
      ownerLabel: null,
      switchThreadId: null,
      loading: false,
    };
  }
  if (!owner || !switchThreadId) return { ...NONE_TARGET, loading: !lookup };
  return {
    origin: EDIT_ORIGIN.OTHER,
    threadId: owner.threadId,
    change: owner.change,
    ownerLabel: ownerTitle || owner.title || switchThreadId.slice(0, SHORT_THREAD_ID_LEN),
    switchThreadId,
    loading: false,
  };
}
