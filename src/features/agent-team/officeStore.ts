/**
 * 办公室对话：每间办公室是一条隐藏 thread（不进对话页侧栏），归属记在宿主 `team.db`。
 *
 * 消息走对话页同一套 chat store、持久化与流式事件，这里只管列表、新建、删除和发送入口；
 * 每轮按团队运行由宿主按绑定解析，前端只带上「这句话直接交给谁」。
 */
import { create } from "zustand";
import type { TeamConversationInfo, TeamWorkspaceChange } from "../../generated/commands";
import { captureAccountScopeToken, requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { fallbackThreadTitle } from "../../stores/chatActions/threadTitle";
import { createChatScopedId } from "../../stores/chatIds";
import { useChatStore } from "../../stores/chatStore";
import { isAuthorizedModelKey, useModelStore } from "../../stores/modelStore";
import { LIBRARY_STATUS, OFFICE_THREAD_PREFIX } from "./constants";
import { directMembersOf } from "./officeFeed";
import type { MentionTarget } from "./mentions";
import type { LibraryStatus, Team, TeamRole } from "./types";

interface OfficeState {
  status: LibraryStatus;
  offices: TeamConversationInfo[];
  /** 打开过的办公室换项目的记录，按时间先后。 */
  changesByThread: Record<string, TeamWorkspaceChange[]>;
}

export const useOfficeStore = create<OfficeState>()(() => ({
  status: LIBRARY_STATUS.IDLE,
  offices: [],
  changesByThread: {},
}));

export async function loadOffices(): Promise<void> {
  if (!captureAccountScopeToken()) return;
  useOfficeStore.setState({ status: LIBRARY_STATUS.LOADING });
  try {
    const offices = await invokeCmd(CMD.TEAM_CONVERSATION_LIST);
    useOfficeStore.setState({ status: LIBRARY_STATUS.READY, offices });
  } catch (error) {
    logger.warn("team offices load failed:", error);
    useOfficeStore.setState({ status: LIBRARY_STATUS.FAILED });
  }
}

/**
 * 静默重读办公室列表：不动 `status`（不闪加载态）。终端新建、删除办公室或改了团队
 * （`team_changed`）时用；读失败只记日志，留着旧列表。
 */
export async function refreshOffices(): Promise<void> {
  if (!captureAccountScopeToken()) return;
  try {
    useOfficeStore.setState({ offices: await invokeCmd(CMD.TEAM_CONVERSATION_LIST) });
  } catch (error) {
    logger.warn("team offices refresh failed:", error);
  }
}

/** 先建隐藏 thread 再绑团队；绑定失败就删掉刚建的 thread，不留没有归属的对话。 */
export async function createOffice(
  team: Team,
  title: string,
  workspaceUuid: string | null,
): Promise<string> {
  const scopeToken = requireAccountScopeToken();
  const id = createChatScopedId(OFFICE_THREAD_PREFIX);
  const thread = await invokeCmd(CMD.THREAD_CREATE, {
    id,
    title,
    workspaceUuid,
    hidden: true,
    scopeToken,
  });
  try {
    const binding = await invokeCmd(CMD.TEAM_CONVERSATION_BIND, {
      threadId: id,
      teamId: team.id,
      scopeToken,
    });
    useOfficeStore.setState((state) => ({
      offices: [
        { ...binding, title: thread.title, updatedAt: thread.updated_at, workspaceUuid },
        ...state.offices,
      ],
    }));
  } catch (error) {
    await invokeCmd(CMD.THREAD_DELETE, { id, scopeToken }).catch((cleanup: unknown) =>
      logger.warn("office thread cleanup failed:", cleanup),
    );
    throw error;
  }
  return id;
}

/**
 * 删对话再解绑，两步都可重做；流式中不删，返回 `false`。不带 `cascadeSubagents`：成员 / 子代理的
 * 隐藏线程不连带删，宿主记下父对话后留着（Q-286-6）。
 */
export async function deleteOffice(threadId: string): Promise<boolean> {
  if (useChatStore.getState().streamingByThread[threadId]) return false;
  const scopeToken = requireAccountScopeToken();
  await invokeCmd(CMD.THREAD_DELETE, { id: threadId, scopeToken });
  await invokeCmd(CMD.TEAM_CONVERSATION_UNBIND, { threadId, scopeToken });
  useOfficeStore.setState((state) => ({
    offices: state.offices.filter((office) => office.threadId !== threadId),
  }));
  return true;
}

/**
 * 在办公室群聊里发言。@ 了成员时这句话直接交给他们；负责人用团队配置的模型，
 * 没配或已不可用时跟随这条对话自己的模型。
 */
export function sendOfficeMessage(
  threadId: string,
  text: string,
  lead: TeamRole | undefined,
  members: MentionTarget[],
): void {
  const chat = useChatStore.getState();
  const segments = chat.segmentsByThread[threadId] ?? [];
  const firstMessage = !segments.some((segment) => segment.role === "user");
  const directMemberIds = directMembersOf(text, members);
  const leadModel = lead?.model ?? "";
  chat.sendMessage({
    threadId,
    content: text,
    chatMode: "agent",
    modelKey: isAuthorizedModelKey(useModelStore.getState().models, leadModel)
      ? leadModel
      : undefined,
    team: directMemberIds.length > 0 ? { directMemberIds } : {},
  });
  useOfficeStore.setState((state) => ({
    offices: state.offices.map((office) =>
      office.threadId === threadId
        ? {
            ...office,
            title: firstMessage ? fallbackThreadTitle(text) : office.title,
            updatedAt: Date.now(),
          }
        : office,
    ),
  }));
}
