/**
 * 删除项目：只移除 StablEdge 里的项目记录和它名下的对话，磁盘上的目录一律不动（设计稿 §3.3，
 * 用户定的方案 A）。侧栏「删除项目…」和设置 › 项目共用这一条路径。
 */
import { useMemo } from "react";
import type { Thread } from "../../entities/chat/coreTypes";
import { useChatStore } from "../../stores/chatStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";

/** 删除前先停掉在跑的本机流；停止原因与用户点「停止」一致。 */
const DELETE_STOP_REASON = "user_stop";

export interface ProjectThreadStats {
  /** 这个项目名下的全部对话（含已归档的）。 */
  threads: readonly Thread[];
  /** 其中正在运行的：本机流或渠道轮次。 */
  running: readonly Thread[];
}

type RunningMap = Readonly<Record<string, unknown>>;

/** 纯函数：给定对话列表与两张运行表，算出某个项目的对话与运行中的对话。 */
export function projectThreadStats(
  threads: readonly Thread[],
  workspaceUuid: string,
  streaming: RunningMap,
  remoteBusy: RunningMap,
): ProjectThreadStats {
  const own = threads.filter((thread) => thread.workspaceUuid === workspaceUuid);
  const running = own.filter((thread) => Boolean(streaming[thread.id] || remoteBusy[thread.id]));
  return { threads: own, running };
}

/** 某个对话此刻是否在运行（本机流或渠道轮次）。 */
export function isThreadRunning(
  threadId: string,
  streaming: RunningMap,
  remoteBusy: RunningMap,
): boolean {
  return Boolean(streaming[threadId] || remoteBusy[threadId]);
}

/** 订阅版：对话列表或运行状态变了就重算。 */
export function useProjectThreadStats(workspaceUuid: string): ProjectThreadStats {
  const threads = useChatStore((s) => s.threads);
  const streaming = useChatStore((s) => s.streamingByThread);
  const remoteBusy = useRemoteTurnStore((s) => s.busyThreads);
  return useMemo(
    () => projectThreadStats(threads, workspaceUuid, streaming, remoteBusy),
    [threads, workspaceUuid, streaming, remoteBusy],
  );
}

/**
 * 删除项目与它名下的全部对话：先停掉在跑的本机流，再删项目记录、清侧栏分组，最后逐个删对话。
 * 任何一步失败都原样抛出，由调用方提示；已经删掉的部分不回滚（与旧的侧栏删除一致）。
 */
export async function deleteProjectWithThreads(workspaceUuid: string): Promise<void> {
  const chat = useChatStore.getState();
  const ids = chat.threads
    .filter((thread) => thread.workspaceUuid === workspaceUuid)
    .map((thread) => thread.id);
  for (const id of ids) {
    if (chat.streamingByThread[id]) chat.stopStreaming(id, DELETE_STOP_REASON);
  }
  await useWorkspaceStore.getState().deleteProject(workspaceUuid);
  // 库里的分组随删项目由宿主清（workspace_delete_plan）；这里只清前端镜像。
  useSidebarFolderStore.getState().forgetWorkspace(workspaceUuid);
  await Promise.all(ids.map((id) => useChatStore.getState().deleteThread(id)));
}
