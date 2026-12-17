/**
 * 草稿变成真实对话时的收养与首发前的就绪闸。
 *
 * - `adoptDraftInto`：草稿里点亮 / 打开的插件、选的安全档和文件访问范围都挂到新对话 id 上，不会并入
 *   之后切过去的别的对话。
 * - `draftThreadPatch`：草稿上选的档位跟着进新对话、草稿选定的项目用掉后清空。用户自己从草稿发
 *   消息、插件把面板锚着的草稿发成真实对话（Q459 接口契约第 10 节第 17 条）走的是同一份。
 * - `pendingNewThreadReady`：首发前要等的在途写入，按先后一次只返回一个——先等宿主把对话落库，
 *   再等草稿上选的安全档写进宿主（docs/mode/手机安全档契约.md §7.1），最后等草稿上选的文件访问范围
 *   写进宿主（docs/events.md §2.61）。调用方等它成功后重新进入发送，失败就拒发——不能带着用户
 *   没选的安全档或访问范围跑；都已就绪时返回 `undefined`，发送保持同步。
 */
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import { DRAFT_THREAD_MODE_KEY, type ChatState } from "../chatState";
import { pendingDraftAccessScope, useThreadAccessScopeStore } from "../threadAccessScopeStore";
import { pendingDraftSafety, useThreadSafetyStore } from "../threadSafetyStore";
import { pendingThreadCreate } from "./threadWorkspaceAction";

export function adoptDraftInto(threadId: string): void {
  usePluginActivationStore.getState().adoptDraft(threadId);
  useThreadSafetyStore.getState().moveDraftTo(threadId);
  useThreadAccessScopeStore.getState().moveDraftTo(threadId);
}

/** 草稿变成 `created` 这条对话时要并进 chat store 的改动；不迁档位的话新对话的视图会回到默认档。 */
export function draftThreadPatch(
  state: Pick<ChatState, "modeByThread" | "explicitModeByThread">,
  created: string,
): Partial<ChatState> {
  const { [DRAFT_THREAD_MODE_KEY]: draftMode, ...modes } = state.modeByThread;
  const { [DRAFT_THREAD_MODE_KEY]: _explicit, ...explicit } = state.explicitModeByThread;
  return {
    draftWorkspaceUuid: null,
    ...(draftMode
      ? {
          modeByThread: { ...modes, [created]: draftMode },
          explicitModeByThread: { ...explicit, [created]: true as const },
        }
      : {}),
  };
}

export function pendingNewThreadReady(threadId: string): Promise<void> | undefined {
  return (
    pendingThreadCreate(threadId) ??
    pendingDraftSafety(threadId) ??
    pendingDraftAccessScope(threadId) ??
    undefined
  );
}
