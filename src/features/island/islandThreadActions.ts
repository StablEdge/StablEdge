/**
 * 岛内对话切换：新建（去重）/ 切换 / 删除 / 系统通知落点。
 *
 * 当前岛对话只认偏好 `island.threadId`：胶囊、提示条、失焦收起、通知上报都读它，所以切换一律
 * 先回写偏好再 `switchThread`，那几处自然跟着新的当前对话走。岛里新建的对话都经
 * `adoptIslandThread` 登记进岛列表（来源标记，见 `islandRoster.ts`）。
 */
import { logger } from "../../platform/log";
import type { DesktopNotifyTarget } from "../../platform/events";
import { useChatStore } from "../../stores/chatStore";
import { USER_THREAD_DELETE } from "../../stores/chatActions/threadConstants";
import { exitIslandToChat, expandIsland, resolveIslandWorkspaceUuid } from "./islandController";
import {
  adoptIslandThread,
  currentIslandThreadId,
  forgetIslandThread,
  isIslandThreadEmpty,
  readIslandThreadIds,
  selectIslandThreads,
} from "./islandRoster";

/** 岛列表（按切换器里的顺序）；岛工作区未设置时为空。 */
export function listIslandThreads() {
  return selectIslandThreads(
    useChatStore.getState().threads,
    readIslandThreadIds(),
    resolveIslandWorkspaceUuid(),
  );
}

/** 这条对话是否属于岛列表（系统通知据此决定留在岛里还是回工作区）。 */
export function isIslandThread(id: string): boolean {
  return listIslandThreads().some((thread) => thread.id === id);
}

/** 切到一条岛对话：先回写 `island.threadId`（小球、提示条、失焦收起都读它），再切 chatStore。 */
export function switchIslandThread(id: string): void {
  adoptIslandThread(id);
  useChatStore.getState().switchThread(id);
}

/**
 * 胶囊「新对话」：当前对话还是空的就不动；岛列表里已有空对话就切过去；都没有才新建。
 * 连点不会攒出一串空对话。
 */
export function newIslandThread(): void {
  const workspaceUuid = resolveIslandWorkspaceUuid();
  if (!workspaceUuid) return;
  const chat = useChatStore.getState();
  const current = currentIslandThreadId();
  const candidates = listIslandThreads().map((thread) => thread.id);
  const ordered = current && candidates.includes(current) ? [current, ...candidates] : candidates;
  const empty = ordered.find((id) => isIslandThreadEmpty(chat, id));
  switchIslandThread(empty ?? chat.createThread(workspaceUuid));
}

/**
 * 删除岛对话。删的是当前对话时切到列表里的下一条（没有下一条就上一条），删光了才新建一条空对话。
 * 宿主删除失败时什么都不改（列表、当前对话保持原样）。
 */
export async function deleteIslandThread(id: string): Promise<void> {
  const before = listIslandThreads();
  const wasCurrent = currentIslandThreadId() === id;
  try {
    await useChatStore.getState().deleteThread(id, USER_THREAD_DELETE);
  } catch (error) {
    logger.warn("island: delete thread failed:", error);
    return;
  }
  forgetIslandThread(id);
  if (!wasCurrent) return;
  const index = before.findIndex((thread) => thread.id === id);
  const rest = before.filter((thread) => thread.id !== id);
  const next = rest[index] ?? rest[index - 1];
  if (next) {
    switchIslandThread(next.id);
    return;
  }
  const workspaceUuid = resolveIslandWorkspaceUuid();
  if (workspaceUuid) switchIslandThread(useChatStore.getState().createThread(workspaceUuid));
}

/**
 * 岛形态下点系统通知：目标是岛对话 → 切过去并展开胶囊，不出岛；别的对话 → 回工作区看
 * （`revealNotificationTarget` 随后会把 chatStore 切到目标对话）。
 */
export function revealIslandNotification(target: DesktopNotifyTarget): void {
  if (target.kind === "thread" && isIslandThread(target.thread_id)) {
    adoptIslandThread(target.thread_id);
    void expandIsland();
    return;
  }
  void exitIslandToChat();
}
