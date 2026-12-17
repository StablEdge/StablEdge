/**
 * Agent 新建对话（`conversation(action="create")`）后把它摆到用户眼前。
 *
 * 三件事，顺序有讲究：
 * 1. **先钉模型与模式**（同步完成）：来信投递循环读 `modelByThread` / `modeByThread`
 *    决定这一轮用哪个模型、哪个档位；晚一步钉就拿不到「沿用发起对话」。
 * 2. 再刷新会话列表：新对话要先出现在 `threads` 里，标签才渲染得出来。
 * 3. 最后把标签加进**含发起对话的那一栏**，但不动 `activeThreadId`——用户当前看到的
 *    对话不能被抢走（新对话会自己开跑，标签上会转圈）。
 *
 * 事件广播到所有窗口，按本窗口的角色分流（{@link createdRole}）：
 * - 开着发起对话、且新对话在同一项目：钉模型 + 在发起对话那一栏开标签（与以前一致）；
 * - 开着发起对话但新对话在别的项目 / 全局：只钉模型、刷新侧栏，提示由工具卡片给出；
 * - 没开发起对话、但本窗口当前就是目标项目：钉模型 + 在聚焦栏开标签（不切换）；
 * - 其余：只刷新侧栏，不替用户开标签，也不拿自己当前的模型去抢着钉。
 * 目标项目没有窗口开着时新对话只出现在侧栏，首信照样由任一窗口按租约认领、后台开跑。
 */
import type { ConversationCreatedPayload } from "../../generated/commands";
import { EVENT } from "../../platform/events";
import { listenHostEventInWindow } from "../../platform/listen";
import { logger } from "../../platform/log";
import { chatGroupTabs } from "../../stores/chatActions/chatGroupActions";
import { withOpenTab } from "../../stores/chatActions/threadActionSupport";
import type { ChatState } from "../../stores/chatState";
import { DEFAULT_CHAT_MODE } from "../../stores/chatState";
import { useChatStore } from "../../stores/chatStore";
import {
  resolveThreadModelKey,
  resolveThreadThinking,
  useModelStore,
} from "../../stores/modelStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { availableModelKey, pinThreadEffort } from "./threadModel";

type CreatedModel = Pick<ConversationCreatedPayload, "model_key" | "reasoning_effort">;

/** 模式固定 Agent Lite（wire 值 "agent"），与 Host 写入的 `mode_signature` 一致。 */
const CREATED_CONVERSATION_MODE = DEFAULT_CHAT_MODE;

/**
 * 钉住新对话的模型与模式。必须在投递来信之前调用：`peerInboxDeliverer` 用这两张表
 * 决定这一轮的模型、档位与思考强度。模型 / 强度优先用新对话记住的（确认卡上选定的），不在本窗口可用清单里
 * 就沿用发起对话正在用的那个（认领时还会再核对一次，见 `threadModel`）。
 */
function pinModelAndMode(threadId: string, fromThreadId: string, payload: CreatedModel): void {
  const { model_key: modelKey, reasoning_effort: effort } = payload;
  const models = useModelStore.getState();
  // 强度记在新对话自己身上；模型回落到发起对话时若档位不属于它，发送时自然回落。
  pinThreadEffort(threadId, effort);
  models.ensureThreadPinned(threadId, {
    modelKey: availableModelKey(modelKey) ?? resolveThreadModelKey(models, fromThreadId),
    enableThinking: resolveThreadThinking(models, fromThreadId),
  });
  useChatStore.setState((state) => ({
    modeByThread: { ...state.modeByThread, [threadId]: CREATED_CONVERSATION_MODE },
  }));
}

/** 含 `threadId` 标签的那一栏；本窗口没开这条对话时返回 null。 */
function groupHolding(state: ChatState, threadId: string): string | null {
  const group = state.chatGroups.find((item) => chatGroupTabs(state, item.id).includes(threadId));
  return group ? group.id : null;
}

/** 往指定栏加一个标签，不切换焦点、不改该栏的当前对话。 */
function addTabToGroup(groupId: string, threadId: string): void {
  useChatStore.setState((state) => {
    if (state.focusedChatGroupId === groupId) {
      return { openTabIds: withOpenTab(state.openTabIds, threadId) };
    }
    return {
      chatGroups: state.chatGroups.map((group) =>
        group.id === groupId ? { ...group, tabIds: withOpenTab(group.tabIds, threadId) } : group,
      ),
    };
  });
}

/** 本窗口对一次新建的角色：在哪一栏开标签（`tabGroup`，不开为 null）、要不要钉模型。 */
interface CreatedRole {
  tabGroup: string | null;
  pin: boolean;
}

export function createdRole(
  state: ChatState,
  payload: ConversationCreatedPayload,
  windowWorkspace: string | null,
): CreatedRole {
  const target = payload.workspace_uuid ?? null;
  const sourceGroup = groupHolding(state, payload.from_thread_id);
  if (sourceGroup) {
    // 发起对话不在列表里（少见）时按同项目处理，保持以前的行为。
    const source = state.threads.find((thread) => thread.id === payload.from_thread_id);
    const sameProject = !source || (source.workspaceUuid ?? null) === target;
    return { tabGroup: sameProject ? sourceGroup : null, pin: true };
  }
  // 全局对话没有「占用窗口」，不替每个全局窗口都开一个标签。
  if (target && target === windowWorkspace) {
    return { tabGroup: state.focusedChatGroupId, pin: true };
  }
  return { tabGroup: null, pin: false };
}

/** 处理一次 `conversation_created`：按角色钉模式与模型 → 刷新列表 → 开标签（不切换）。 */
export async function openCreatedConversation(payload: ConversationCreatedPayload): Promise<void> {
  const { thread_id: threadId, from_thread_id: fromThreadId } = payload;
  if (!threadId || !fromThreadId || threadId === fromThreadId) return;
  const windowWorkspace = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
  const role = createdRole(useChatStore.getState(), payload, windowWorkspace);
  if (role.pin) pinModelAndMode(threadId, fromThreadId, payload);
  await useChatStore.getState().refreshThreadList();
  const chat = useChatStore.getState();
  if (!chat.threads.some((thread) => thread.id === threadId)) {
    // 建好就被删 / 账号作用域已切换：别为一个不存在的对话开标签。
    return;
  }
  if (role.tabGroup) addTabToGroup(role.tabGroup, threadId);
}

/** 订阅新建对话事件。返回清理函数。 */
export function installConversationCreatedOpener(): () => void {
  // 宿主对所有窗口广播，分流在 `createdRole`。
  const off = listenHostEventInWindow(EVENT.HOST.CONVERSATION_CREATED, (event) => {
    void openCreatedConversation(event.payload).catch((error: unknown) => {
      logger.warn("open created conversation failed:", error);
    });
  });
  return () => {
    void off.then((unlisten) => unlisten());
  };
}
