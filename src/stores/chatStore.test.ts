import { beforeEach, describe, expect, it, vi } from "vitest";
import { setApprovalEdit, takeApprovalEdits } from "../features/chat/approval-edits/approvalEdits";
import { CMD } from "../platform/commands";
import { useChatStore } from "./chatStore";
import { markThreadHydrated } from "./chatHydrationGate";
import { DRAFT_THREAD_MODE_KEY } from "./chatState";
import { createSegment } from "./renderTurns";
import { useModelStore } from "./modelStore";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const listenHostEventMock = vi.hoisted(() => vi.fn(() => Promise.resolve(() => undefined)));
const ensureFreshTokenMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

vi.mock("../platform/listen", () => ({
  listenHostEvent: listenHostEventMock,
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

// 撤回系统通知也走 invokeCmd，会挤掉下面「最后一次调用」断言里的审批提交；撤回另有专测。
vi.mock("../features/desktop-notification/pendingCardNotifications", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../features/desktop-notification/pendingCardNotifications")
  >()),
  retractPendingCardNotification: vi.fn(),
}));

vi.mock("../api/client", () => ({
  apiClient: {
    ensureFreshToken: ensureFreshTokenMock,
  },
}));

describe("chatStore sendMessage stream id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const id of ["thread-1", "thread-2"]) markThreadHydrated(id);
    vi.useRealTimers();

    invokeCmdMock.mockResolvedValue(undefined);
    listenHostEventMock.mockResolvedValue(vi.fn());
    ensureFreshTokenMock.mockResolvedValue(undefined);
    useModelStore.setState({
      models: [{ key: "test-model", label: "Test", displayName: "Test" }],
      selectedModelKey: "test-model",
    });

    useChatStore.setState({
      threads: [
        {
          id: "thread-1",
          title: "Thread 1",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeThreadId: "thread-1",
      segmentsByThread: { "thread-1": [] },
      hydratedRevisionByThread: { "thread-1": 0, "thread-2": 0 },
      fileOutputsByThread: {},
      streamingByThread: {},
      isStreaming: false,
      currentStreamingTurnId: null,
      statusTextByThread: {},
      statusText: null,
      modeByThread: {},
      explicitModeByThread: {},
      pendingModeBoundaryByThread: {},
      modeTransitioningByThread: {},
      _loaded: true,
    });
  });

  it("sends a stream_id that is independent from the assistant turn id", async () => {
    useChatStore.getState().sendMessage({ content: "hello" });

    await vi.waitFor(() => {
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.any(Object));
    });

    const agentSendCall = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
    expect(agentSendCall).toBeTruthy();

    const request = agentSendCall?.[1].request as { stream_id: string };
    const assistantTurnId = useChatStore.getState().currentStreamingTurnId;

    expect(assistantTurnId).toMatch(/^turn-assistant-/);
    expect(request.stream_id).toMatch(/^stream-/);
    expect(request.stream_id).not.toEqual(assistantTurnId);
  });

  it("does not put the current user turn into history (avoids duplicate user wire)", async () => {
    useChatStore.getState().sendMessage({ content: "黄金分割" });

    await vi.waitFor(() => {
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.any(Object));
    });

    const agentSendCall = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
    const request = agentSendCall?.[1].request as { message: string; history: unknown[] };
    expect(request.message).toBe("黄金分割");
    expect(request.history).toEqual([]);
  });

  it("forwards only explicitly supplied Host plugin bindings (primary first)", async () => {
    const pluginBindings = [
      {
        instance_id: "instance-1",
        plugin_id: "com.example.board",
        plugin_version: "1.0.0",
        workspace_id: "main",
        snapshot_version: 2,
        skill_name: "plugin.com.example.board",
      },
      {
        instance_id: "instance-2",
        plugin_id: "com.example.tts",
        plugin_version: "0.2.0",
        workspace_id: "studio",
        snapshot_version: 5,
        skill_name: "plugin.com.example.tts",
      },
    ];
    useChatStore.getState().sendMessage({ content: "整理当前插件", pluginBindings });

    await vi.waitFor(() => {
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.any(Object));
    });

    const agentSendCall = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
    expect(agentSendCall?.[1].request.plugin_bindings).toEqual(pluginBindings);
  });

  it("stores chat mode by active thread and draft thread key", async () => {
    await useChatStore.getState().setThreadMode(null, "chat");
    expect(useChatStore.getState().modeByThread[DRAFT_THREAD_MODE_KEY]).toBe("chat");

    await useChatStore.getState().setThreadMode("thread-1", "plan");
    expect(useChatStore.getState().modeByThread["thread-1"]).toBe("plan");
  });

  it("sends to an explicit thread without switching to activeThreadId", async () => {
    useChatStore.setState({
      threads: [
        { id: "thread-1", title: "Thread 1", createdAt: 1, updatedAt: 1 },
        { id: "thread-2", title: "Thread 2", createdAt: 2, updatedAt: 2 },
      ],
      activeThreadId: "thread-1",
      segmentsByThread: { "thread-1": [], "thread-2": [] },
      streamingByThread: {},
    });

    useChatStore.getState().sendMessage({ threadId: "thread-2", content: "background" });

    await vi.waitFor(() => {
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SEND_MESSAGE, expect.any(Object));
    });

    const agentSendCall = invokeCmdMock.mock.calls.find(([cmd]) => cmd === CMD.AGENT_SEND_MESSAGE);
    const request = agentSendCall?.[1].request as { thread_id: string; message: string };
    expect(request.thread_id).toBe("thread-2");
    expect(request.message).toBe("background");
    expect(useChatStore.getState().segmentsByThread["thread-1"]).toEqual([]);
    expect(useChatStore.getState().segmentsByThread["thread-2"]).toHaveLength(2);
  });

  it("resolves HITL updates by id when the target thread is not active", async () => {
    useChatStore.setState({
      activeThreadId: "thread-1",
      segmentsByThread: {
        "thread-1": [],
        "thread-2": [
          createSegment("thread-2", "turn-a", 1, "assistant", "tool_permission", "", {
            metadata: { approvalId: "approval-2", toolName: "file_modify", status: "pending" },
          }),
          createSegment("thread-2", "turn-b", 2, "assistant", "ask_question", "", {
            metadata: { questionId: "question-2" },
          }),
        ],
      },
    });

    await useChatStore.getState().submitToolApproval("approval-2", true, "file_modify", "once");
    await useChatStore.getState().submitQuestionAnswer("question-2", "answer");

    const segments = useChatStore.getState().segmentsByThread["thread-2"];
    expect(segments[0].metadata?.status).toBe("approved");
    expect(segments[1].metadata?.answer).toBe("answer");
    expect(useChatStore.getState().segmentsByThread["thread-1"]).toEqual([]);
  });

  // sidecar 的 pending 提问是进程内存：120s 超时或 sidecar 重启后 `/answer-question`
  // 仍回 200 但 `success: false`。若照旧写入 answer，卡片会显示"已回答"而 Agent 根本
  // 没收到；若静默返回，按钮又永远像可点。两条路都必须落到"已失效"。
  it.each([
    [
      "sidecar 未认领应答（success: false）",
      () => invokeCmdMock.mockResolvedValue({ success: false }),
    ],
    [
      "提交本身失败（sidecar 重启中）",
      () => invokeCmdMock.mockRejectedValue(new Error("Sidecar 尚未就绪")),
    ],
  ])("%s 时把提问标记为已失效而非已回答", async (_name, arrange) => {
    useChatStore.setState({
      activeThreadId: "thread-1",
      segmentsByThread: {
        "thread-1": [
          createSegment("thread-1", "turn-a", 1, "assistant", "ask_question", "", {
            metadata: { questionId: "question-1" },
          }),
        ],
      },
    });
    arrange();

    await useChatStore.getState().submitQuestionAnswer("question-1", "选项 A");

    const segment = useChatStore.getState().segmentsByThread["thread-1"][0];
    expect(segment.metadata?.answerExpired).toBe(true);
    expect(segment.metadata?.answer).toBeUndefined();
  });

  // 失效后的回答由调用方改作新消息发出：发出了就把回答和"已转发"记在卡片上，被认领则不转发。
  it("提问失效且回答已转发时记下回答与转发标记", async () => {
    useChatStore.setState({
      activeThreadId: "thread-1",
      segmentsByThread: {
        "thread-1": [
          createSegment("thread-1", "turn-a", 1, "assistant", "ask_question", "", {
            metadata: { questionId: "question-1" },
          }),
        ],
      },
    });
    const onExpired = vi.fn(() => true);
    invokeCmdMock.mockResolvedValue({ success: false });
    await useChatStore.getState().submitQuestionAnswer("question-1", "选项 A", null, onExpired);
    expect(onExpired).toHaveBeenCalledOnce();
    const meta = useChatStore.getState().segmentsByThread["thread-1"][0].metadata;
    expect(meta).toMatchObject({ answer: "选项 A", answerExpired: true, answerForwarded: true });

    onExpired.mockClear();
    invokeCmdMock.mockResolvedValue({ success: true });
    await useChatStore.getState().submitQuestionAnswer("question-1", "选项 B", null, onExpired);
    expect(onExpired).not.toHaveBeenCalled();
  });

  // 审批比提问更不能忽略 `success: false`：照旧写 approved 会让工具卡片打上 ✓，
  // 用户以为放行已生效，而工具其实没跑。
  it.each([
    [
      "sidecar 未认领审批（success: false）",
      () => invokeCmdMock.mockResolvedValue({ success: false }),
    ],
    [
      "提交本身失败（sidecar 重启中）",
      () => invokeCmdMock.mockRejectedValue(new Error("Sidecar 尚未就绪")),
    ],
  ])("%s 时把审批标记为已失效而非已允许", async (_name, arrange) => {
    useChatStore.setState({
      activeThreadId: "thread-1",
      segmentsByThread: {
        "thread-1": [
          createSegment("thread-1", "turn-a", 1, "assistant", "tool_permission", "", {
            metadata: { approvalId: "ap-1", toolName: "file_modify", status: "pending" },
          }),
        ],
      },
    });
    arrange();

    await useChatStore.getState().submitToolApproval("ap-1", true, "file_modify", "once");

    expect(useChatStore.getState().segmentsByThread["thread-1"][0].metadata?.status).toBe(
      "expired",
    );
  });

  it.each([
    ["once", { sessionWide: false, sessionScope: "category" }],
    ["category", { sessionWide: true, sessionScope: "category" }],
    ["turn", { sessionWide: true, sessionScope: "turn" }],
  ] as const)("把放行档次 %s 翻译成 sidecar 的两个线上字段", async (scope, wire) => {
    await useChatStore.getState().submitToolApproval("ap-1", true, "file_modify", scope);

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_SUBMIT_TOOL_APPROVAL, {
      approvalId: "ap-1",
      approved: true,
      toolName: "file_modify",
      ...wire,
    });
  });

  it("批准时带上卡上改过的参数，拒绝时丢掉", async () => {
    setApprovalEdit("ap-1", "model", "picked-model");
    await useChatStore.getState().submitToolApproval("ap-1", true, "conversation", "once");
    expect(invokeCmdMock).toHaveBeenLastCalledWith(CMD.AGENT_SUBMIT_TOOL_APPROVAL, {
      approvalId: "ap-1",
      approved: true,
      toolName: "conversation",
      sessionWide: false,
      sessionScope: "category",
      edits: { model: "picked-model" },
    });

    setApprovalEdit("ap-2", "model", "picked-model");
    await useChatStore.getState().submitToolApproval("ap-2", false, "conversation", "once");
    expect(invokeCmdMock).toHaveBeenLastCalledWith(
      CMD.AGENT_SUBMIT_TOOL_APPROVAL,
      expect.not.objectContaining({ edits: expect.anything() }),
    );
    // 拒绝时也已取走，不会残留到下一次提交。
    expect(takeApprovalEdits("ap-2")).toBeUndefined();
  });

  it("MCP 确认卡拒绝时也带上决定与备注", async () => {
    setApprovalEdit("ap-3", "mcp_decision", "deny");
    setApprovalEdit("ap-3", "mcp_note", "不要");
    await useChatStore.getState().submitToolApproval("ap-3", false, "mcp__fs__write", "once");
    expect(invokeCmdMock).toHaveBeenLastCalledWith(
      CMD.AGENT_SUBMIT_TOOL_APPROVAL,
      expect.objectContaining({
        approved: false,
        sessionWide: false,
        edits: { mcp_decision: "deny", mcp_note: "不要" },
      }),
    );
  });
});
