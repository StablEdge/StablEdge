/**
 * 窗口启动时默认打开哪条对话。
 *
 * - 新开的窗口：向宿主取一次「为哪条对话而开」（`window_boot_thread`），有就打开它；
 *   没有（「文件 › 新建窗口」）就停在本窗口当前项目的新对话草稿上。
 * - 主窗口：沿用「最近一条对话」，但跳过别的窗口开着的对话。
 */
import { isMainWindow, takeWindowBootThread } from "../../platform/windowIdentity";
import { logger } from "../../platform/log";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { threadOwnerWindow, useThreadOwnersStore } from "./threadOwnersStore";

export interface BootThreadCandidate {
  id: string;
  workspaceUuid?: string | null;
}

export interface BootThreadChoice {
  /** 要激活的对话；`null` = 停在新对话草稿上。 */
  threadId: string | null;
  /** 草稿绑定的项目（仅 `threadId === null` 时有意义）。 */
  draftWorkspaceUuid: string | null;
}

/** 主窗口：取第一条（最近一条）没在别的窗口打开的对话。 */
export function pickBootThread(
  threads: readonly BootThreadCandidate[],
  options: { isOpenElsewhere: (threadId: string) => boolean },
): BootThreadChoice {
  const free = threads.find((thread) => !options.isOpenElsewhere(thread.id));
  return { threadId: free?.id ?? null, draftWorkspaceUuid: null };
}

async function takeBootThreadId(): Promise<string | null> {
  try {
    return await takeWindowBootThread();
  } catch (error) {
    logger.warn(`读取新窗口要打开的对话失败: ${String(error)}`);
    return null;
  }
}

/** 先重拉「别的窗口开着哪些对话」，再按窗口身份挑选。 */
export async function resolveBootThread(
  threads: readonly BootThreadCandidate[],
): Promise<BootThreadChoice> {
  await useThreadOwnersStore.getState().refresh();
  if (isMainWindow()) {
    return pickBootThread(threads, {
      isOpenElsewhere: (threadId) => threadOwnerWindow(threadId) !== null,
    });
  }
  const bootId = await takeBootThreadId();
  if (bootId && threads.some((thread) => thread.id === bootId)) {
    return { threadId: bootId, draftWorkspaceUuid: null };
  }
  // 空窗口：停在本窗口当前项目（宿主建窗时取调用窗口的当前项目）的新对话草稿上。
  await useWorkspaceStore.getState().load();
  const own = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
  return { threadId: null, draftWorkspaceUuid: own };
}
