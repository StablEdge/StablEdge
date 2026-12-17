// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { CMD } from "../../../platform/commands";

const loadTaskBuilderSegments = vi.fn();
const ensureTaskBuilderThread = vi.fn();
const invokeCmd = vi.fn();

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

vi.mock("./taskBuilderPersistence", () => ({
  buildTaskBuilderHistory: vi.fn(() => []),
  ensureTaskBuilderThread: (...args: unknown[]) => ensureTaskBuilderThread(...args),
  loadTaskBuilderSegments: (...args: unknown[]) => loadTaskBuilderSegments(...args),
  saveTaskBuilderSegments: vi.fn(),
  taskBuilderThreadId: (taskId: string, sessionId?: string) =>
    `task-builder-${taskId}${sessionId ? `-${sessionId}` : ""}`,
}));

import { requestTaskBuilderStreamAttention } from "./taskBuilderConversations";
import { useTaskBuilderStore } from "./taskBuilderStore";

const question = {
  questionId: "question-1",
  question: "继续吗？",
  options: [],
  allowMultiple: false,
};
const approval = {
  approvalId: "approval-1",
  toolName: "shell",
  toolInput: {},
  approvalMode: "always" as const,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("taskBuilderStore stream attention", () => {
  beforeEach(() => {
    loadTaskBuilderSegments.mockReset().mockResolvedValue([]);
    ensureTaskBuilderThread.mockReset().mockResolvedValue(undefined);
    invokeCmd.mockReset().mockResolvedValue(undefined);
    useTaskBuilderStore.setState({
      open: false,
      conversationsByTask: {
        task1: [
          { id: "thread-1", title: "会话 1", createdAt: 1, updatedAt: 1 },
          { id: "thread-2", title: "会话 2", createdAt: 2, updatedAt: 2 },
        ],
      },
      openTabIdsByTask: { task1: ["thread-2"] },
      activeThreadByTask: { task1: "thread-2" },
      activeTaskId: "task1",
      hydratedTaskId: "task1",
      threadId: "thread-2",
      streamId: "stream-current",
      segments: [],
      streaming: true,
      streamingThreadId: "thread-1",
      pendingQuestion: question,
      pendingApproval: approval,
      error: null,
    });
  });

  it("attention 打开面板、切到所属会话并确保标签已打开", () => {
    const segments = [{ id: "stream-segment" }] as unknown as ChatSegment[];

    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-1", segments);

    const state = useTaskBuilderStore.getState();
    expect(state.open).toBe(true);
    expect(state.activeTaskId).toBe("task1");
    expect(state.hydratedTaskId).toBe("task1");
    expect(state.threadId).toBe("thread-1");
    expect(state.activeThreadByTask.task1).toBe("thread-1");
    expect(state.openTabIdsByTask.task1).toEqual(["thread-2", "thread-1"]);
    expect(state.segments).toBe(segments);
  });

  it("非 task 所属 conversation 不响应 attention", () => {
    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-missing", []);

    const state = useTaskBuilderStore.getState();
    expect(state.open).toBe(false);
    expect(state.threadId).toBe("thread-2");
  });

  it("手动切走、创建会话和关闭其他标签均保留 pending HITL", async () => {
    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-1", []);
    await useTaskBuilderStore.getState().switchConversation("task1", "thread-2");
    expect(useTaskBuilderStore.getState().pendingQuestion).toEqual(question);
    expect(useTaskBuilderStore.getState().pendingApproval).toEqual(approval);

    await useTaskBuilderStore.getState().createConversation("task1", "任务");
    expect(useTaskBuilderStore.getState().pendingQuestion).toEqual(question);
    expect(useTaskBuilderStore.getState().pendingApproval).toEqual(approval);

    await useTaskBuilderStore.getState().closeConversation("task1", "thread-2", "任务");
    expect(useTaskBuilderStore.getState().pendingQuestion).toEqual(question);
    expect(useTaskBuilderStore.getState().pendingApproval).toEqual(approval);
  });

  it("迟到旧 stream 不得请求 attention 抢焦点", () => {
    const focusStreamAttention = vi.fn();

    requestTaskBuilderStreamAttention(
      { streamId: "stream-current", focusStreamAttention },
      "stream-old",
      "task1",
      "thread-1",
      [],
    );

    expect(focusStreamAttention).not.toHaveBeenCalled();
  });

  it("较早 switch 的 load 完成后不得覆盖 stream attention", async () => {
    const loadedSegments = [{ id: "loaded-old-tab" }] as unknown as ChatSegment[];
    const streamSegments = [{ id: "stream-current" }] as unknown as ChatSegment[];
    const loading = deferred<ChatSegment[]>();
    loadTaskBuilderSegments.mockReturnValueOnce(loading.promise);
    useTaskBuilderStore.setState({
      threadId: "thread-1",
      segments: [],
      activeThreadByTask: { task1: "thread-1" },
    });

    const switching = useTaskBuilderStore.getState().switchConversation("task1", "thread-2");
    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-1", streamSegments);
    loading.resolve(loadedSegments);
    await switching;

    const state = useTaskBuilderStore.getState();
    expect(state.threadId).toBe("thread-1");
    expect(state.activeThreadByTask.task1).toBe("thread-1");
    expect(state.segments).toBe(streamSegments);
    expect(state.pendingQuestion).toEqual(question);
    expect(state.pendingApproval).toEqual(approval);
  });

  it("较早 create 完成后不得反抢焦点，并清理隐藏线程", async () => {
    const ensuring = deferred<void>();
    const streamSegments = [{ id: "stream-current" }] as unknown as ChatSegment[];
    ensureTaskBuilderThread.mockReturnValueOnce(ensuring.promise);

    const creating = useTaskBuilderStore.getState().createConversation("task1", "任务");
    const hiddenThreadId = ensureTaskBuilderThread.mock.calls[0][0] as string;
    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-1", streamSegments);
    ensuring.resolve();
    await creating;

    const state = useTaskBuilderStore.getState();
    expect(state.threadId).toBe("thread-1");
    expect(state.segments).toBe(streamSegments);
    expect(state.conversationsByTask.task1.map((item) => item.id)).not.toContain(hiddenThreadId);
    // 整参数比对：自动清理不带 cascadeSubagents，不连带删子代理对话（Q-286-6）。
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_DELETE, {
      id: hiddenThreadId,
      scopeToken: expect.objectContaining({ principalKey: "test" }),
    });
    for (const [, args] of invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_DELETE)) {
      expect(args).not.toHaveProperty("cascadeSubagents");
    }
    expect(state.pendingQuestion).toEqual(question);
    expect(state.pendingApproval).toEqual(approval);
  });

  it.each([
    ["once", true, { sessionWide: false, sessionScope: "category" }],
    ["category", true, { sessionWide: true, sessionScope: "category" }],
    ["turn", true, { sessionWide: true, sessionScope: "turn" }],
    [undefined, false, { sessionWide: false, sessionScope: "category" }],
  ] as const)("确认卡点的 %s 档原样上报（批准=%s）", async (scope, approved, expected) => {
    await useTaskBuilderStore.getState().submitApproval(approved, scope);

    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_SUBMIT_TOOL_APPROVAL, {
      approvalId: "approval-1",
      approved,
      toolName: "shell",
      ...expected,
    });
    expect(useTaskBuilderStore.getState().pendingApproval).toBeNull();
  });

  it("较早 close 的 load 完成后不得反抢焦点", async () => {
    const loading = deferred<ChatSegment[]>();
    const streamSegments = [{ id: "stream-current" }] as unknown as ChatSegment[];
    loadTaskBuilderSegments.mockReturnValueOnce(loading.promise);
    useTaskBuilderStore.setState((state) => ({
      conversationsByTask: {
        task1: [
          ...state.conversationsByTask.task1,
          { id: "thread-3", title: "会话 3", createdAt: 3, updatedAt: 3 },
        ],
      },
      openTabIdsByTask: { task1: ["thread-1", "thread-3", "thread-2"] },
    }));

    const closing = useTaskBuilderStore.getState().closeConversation("task1", "thread-2", "任务");
    useTaskBuilderStore.getState().focusStreamAttention("task1", "thread-1", streamSegments);
    loading.resolve([{ id: "closed-old-tab" }] as unknown as ChatSegment[]);
    await closing;

    const state = useTaskBuilderStore.getState();
    expect(state.threadId).toBe("thread-1");
    expect(state.activeThreadByTask.task1).toBe("thread-1");
    expect(state.segments).toBe(streamSegments);
    expect(state.openTabIdsByTask.task1).toContain("thread-2");
    expect(state.pendingQuestion).toEqual(question);
    expect(state.pendingApproval).toEqual(approval);
  });

  it("删任务时一并删的构建器对话不连带删子代理对话（Q-286-6）", async () => {
    await useTaskBuilderStore.getState().deleteTaskConversations("task1");

    const deleted = invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.THREAD_DELETE);
    expect(deleted.map(([, args]) => (args as { id: string }).id).sort()).toEqual([
      "task-builder-task1",
      "thread-1",
      "thread-2",
    ]);
    for (const [, args] of deleted) expect(args).not.toHaveProperty("cascadeSubagents");
  });
});
