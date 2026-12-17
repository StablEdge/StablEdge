/**
 * 办公室的项目：开聊后也能换（普通对话有消息即锁定，不走这里），换时宿主记一条切换，
 * 群聊据此画分界线。有人在工作时宿主拒绝，前端也先拦住。
 */
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useOfficeStore } from "./officeStore";

export async function loadWorkspaceChanges(threadId: string): Promise<void> {
  try {
    const changes = await invokeCmd(CMD.TEAM_WORKSPACE_CHANGE_LIST, { threadId });
    useOfficeStore.setState((state) => ({
      changesByThread: { ...state.changesByThread, [threadId]: changes },
    }));
  } catch (error) {
    logger.warn("office workspace changes load failed:", error);
  }
}

/** 换成 `workspaceUuid`（`null` = 不绑定项目）；团队还在工作时不换，返回 `false`。 */
export async function setOfficeWorkspace(
  threadId: string,
  workspaceUuid: string | null,
): Promise<boolean> {
  if (useChatStore.getState().streamingByThread[threadId]) return false;
  const change = await invokeCmd(CMD.TEAM_CONVERSATION_SET_WORKSPACE, {
    threadId,
    workspaceUuid,
    scopeToken: requireAccountScopeToken(),
  });
  if (!change) return true;
  useOfficeStore.setState((state) => ({
    offices: state.offices.map((office) =>
      office.threadId === threadId ? { ...office, workspaceUuid } : office,
    ),
    changesByThread: {
      ...state.changesByThread,
      [threadId]: [...(state.changesByThread[threadId] ?? []), change],
    },
  }));
  return true;
}
