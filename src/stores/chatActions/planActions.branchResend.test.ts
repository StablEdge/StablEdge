import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useChatStore } from "../chatStore";
import { useModelStore } from "../modelStore";
import { createSegment } from "../renderTurns";
import { markThreadHydrated, revokeThreadHydration } from "../chatHydrationGate";
import { StrictSaveNotHydratedError } from "../chatSaveStrict";
import { useSystemReminderStore } from "../../features/system-reminders/systemReminderStore";
import { BRANCH_RESEND_FAILED_REMINDER_ID_PREFIX } from "./planActions";
import { initI18n } from "../../i18n";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

const THREAD_ID = "thread-branch";
const EARLIER_TURN_ID = "turn-user-0";
const USER_TURN_ID = "turn-user-1";
const ASSISTANT_TURN_ID = "turn-assistant-1";
const MODEL_KEY = "claude";
const NEW_CONTENT = "改过的问题";

const sendMessageMock = vi.fn();
const originalSendMessage = useChatStore.getState().sendMessage;
const originalEnsureThreadHydrated = useChatStore.getState().ensureThreadHydrated;

function seedSegments() {
  return [
    createSegment(THREAD_ID, EARLIER_TURN_ID, 1, "user", "user", "更早的问题"),
    createSegment(THREAD_ID, "turn-assistant-0", 2, "assistant", "assistant_final", "更早的回答"),
    createSegment(THREAD_ID, USER_TURN_ID, 3, "user", "user", "原问题"),
    createSegment(THREAD_ID, ASSISTANT_TURN_ID, 4, "assistant", "assistant_final", "回答"),
  ];
}

function invokedCommands(): string[] {
  return invokeCmdMock.mock.calls.map(([cmd]) => cmd as string);
}

describe("branchAndResend 只截断到被编辑的那一轮", () => {
  // 改发失败提示的标题走 tChat，node 环境下要先初始化语言包，否则取到 undefined。
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useSystemReminderStore.getState().reset();
    markThreadHydrated(THREAD_ID);
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) return [];
      if (cmd === CMD.THREAD_LIST) return [{ id: THREAD_ID, cache_epoch: 3 }];
      return undefined;
    });
    useModelStore.setState({
      models: [{ key: MODEL_KEY, label: "Claude", displayName: "Claude" }],
      selectedModelKey: MODEL_KEY,
      modelByThread: {},
    });
    useChatStore.setState({
      threads: [{ id: THREAD_ID, title: "Thread", createdAt: 1, updatedAt: 1, cacheEpoch: 3 }],
      activeThreadId: THREAD_ID,
      hydratedRevisionByThread: { [THREAD_ID]: 0 },
      segmentsByThread: { [THREAD_ID]: seedSegments() },
      renderPagesByThread: {},
      streamingByThread: {},
      statusTextByThread: {},
      completedUnreadThreadIds: [],
      sendMessage: sendMessageMock,
    });
  });

  afterEach(() => {
    useChatStore.setState({
      sendMessage: originalSendMessage,
      ensureThreadHydrated: originalEnsureThreadHydrated,
    });
    useSystemReminderStore.getState().reset();
  });

  it("找到用户片段时截掉这一轮及之后的历史并重发", async () => {
    await useChatStore.getState().branchAndResend(USER_TURN_ID, NEW_CONTENT, {
      threadId: THREAD_ID,
      modelKey: MODEL_KEY,
    });

    const kept = useChatStore.getState().segmentsByThread[THREAD_ID];
    expect(kept.map((seg) => seg.seqNo)).toEqual([1, 2]);
    expect(invokedCommands()).toContain(CMD.THREAD_MESSAGES_SAVE);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({ content: NEW_CONTENT, threadId: THREAD_ID }),
    );
  });

  it("找不到用户片段时不截断、不备份、不重发", async () => {
    await useChatStore.getState().branchAndResend("turn-missing", NEW_CONTENT, {
      threadId: THREAD_ID,
      modelKey: MODEL_KEY,
    });

    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(4);
    expect(invokedCommands()).not.toContain(CMD.THREAD_UPDATE);
    expect(invokedCommands()).not.toContain(CMD.THREAD_MESSAGES_SAVE);
    expect(invokedCommands()).not.toContain(CMD.THREAD_MESSAGES_BACKUP);
    expect(invokedCommands()).not.toContain(CMD.AGENT_ACTIVE_STREAMS);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("取消在途流期间用户片段被删掉时不截断、不重发", async () => {
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.AGENT_ACTIVE_STREAMS) {
        useChatStore.setState({ segmentsByThread: { [THREAD_ID]: seedSegments().slice(0, 2) } });
        return [];
      }
      return undefined;
    });

    await useChatStore.getState().branchAndResend(USER_TURN_ID, NEW_CONTENT, {
      threadId: THREAD_ID,
      modelKey: MODEL_KEY,
    });

    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(2);
    expect(invokedCommands()).not.toContain(CMD.THREAD_MESSAGES_SAVE);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("同一轮连续调用两次不会把整条对话截空", async () => {
    const options = { threadId: THREAD_ID, modelKey: MODEL_KEY };
    await useChatStore.getState().branchAndResend(USER_TURN_ID, NEW_CONTENT, options);
    await useChatStore.getState().branchAndResend(USER_TURN_ID, NEW_CONTENT, options);

    const kept = useChatStore.getState().segmentsByThread[THREAD_ID];
    expect(kept.map((seg) => seg.seqNo)).toEqual([1, 2]);
    expect(invokedCommands().filter((cmd) => cmd === CMD.THREAD_MESSAGES_SAVE)).toHaveLength(1);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  it("水合后标记被撤、截断被拒时提示改发失败，对话原样保留、不重发", async () => {
    // 模拟水合完成后、截断之前常规保存连续失败撤掉了水合标记。
    useChatStore.setState({
      ensureThreadHydrated: async (threadId: string) => revokeThreadHydration(threadId),
    });

    await expect(
      useChatStore.getState().branchAndResend(USER_TURN_ID, NEW_CONTENT, {
        threadId: THREAD_ID,
        modelKey: MODEL_KEY,
      }),
    ).rejects.toBeInstanceOf(StrictSaveNotHydratedError);

    expect(useChatStore.getState().segmentsByThread[THREAD_ID]).toHaveLength(4);
    expect(invokedCommands()).not.toContain(CMD.THREAD_MESSAGES_SAVE);
    expect(sendMessageMock).not.toHaveBeenCalled();
    const reminderId = `${BRANCH_RESEND_FAILED_REMINDER_ID_PREFIX}${THREAD_ID}`;
    const { reminders } = useSystemReminderStore.getState();
    const reminder = reminders.find((item) => item.id === reminderId);
    expect(reminder?.tone).toBe("warning");
    expect(reminder?.title).toBeTruthy();
  });
});
