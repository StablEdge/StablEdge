import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { AssistantTurnBody } from "../components/Chat/AssistantTurnBody";
import { initI18n } from "../i18n";
import { buildHistoryFromSegments, normalizeLoadedSegments } from "./historyBuilder";
import { buildRenderTurns, createSegment } from "./renderTurns";
import {
  createStreamLocalState,
  handleStreamEvent,
  type StreamContext,
} from "./agentStreamHandler";
import { resetChatPersistenceForTest, saveThreadNow } from "./chatPersistence";
import { markThreadHydrated, resetThreadHydration } from "./chatHydrationGate";
import type { ChatState } from "./chatState";
import { clearAccountScopeToken, installAccountScopeToken } from "../platform/accountScope";

const invokeCmdMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmdMock(...args),
}));

// AssistantTurnBody 的权限卡会静态引入 Monaco diff；本回归不经过该分支，
// 在 jsdom 中隔离编辑器运行时，保留真实的工具卡/compact 卡渲染。
vi.mock("../components/editor/MiniMonacoDiff", () => ({
  MiniMonacoDiff: () => null,
}));

const THREAD_ID = "thread-cross-regression";
const TURN_ID = "turn-assistant-cross-regression";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function createStreamHarness() {
  installAccountScopeToken({
    authTenantId: "tenant-a",
    principalKey: "p2_test",
    storageTenantKey: "tenant-a",
    storageUserKey: "p2_test",
    generation: 1,
  });
  markThreadHydrated(THREAD_ID);
  const placeholder = createSegment(THREAD_ID, TURN_ID, 0, "assistant", "assistant_final", "");
  const state = {
    segmentsByThread: { [THREAD_ID]: [placeholder] },
  } as Partial<ChatState> as ChatState;
  const set = (updater: Partial<ChatState> | ((current: ChatState) => Partial<ChatState>)) => {
    const partial = typeof updater === "function" ? updater(state) : updater;
    Object.assign(state, partial);
  };
  const ctx: StreamContext = {
    threadId: THREAD_ID,
    assistantTurnId: TURN_ID,
    get: () => state,
    set,
    scheduleSave: vi.fn(),
  };
  return { state, ctx, local: createStreamLocalState() };
}

function latestSavedPayload(): string {
  const calls = invokeCmdMock.mock.calls.filter(
    ([command]) => command === CMD.THREAD_MESSAGES_SAVE,
  );
  const args = calls.at(-1)?.[1] as { data?: string } | undefined;
  if (!args?.data) throw new Error("expected persisted thread payload");
  return args.data;
}

afterEach(() => {
  resetChatPersistenceForTest();
  resetThreadHydration();
  clearAccountScopeToken();
  invokeCmdMock.mockClear();
});

describe("sidecar events → persistence reload → history and renderer", () => {
  it("keeps plugin tool evidence and recoverable compact state across reload", async () => {
    const { state, ctx, local } = createStreamHarness();
    const events: Array<Record<string, unknown>> = [
      {
        type: "tool_delta",
        id: "plugin-call-1",
        name: "plugin_workspace",
        args: "",
      },
      {
        type: "tool_start",
        call_id: "plugin-call-1",
        tool: "plugin_workspace",
        input: '{"action":"list_files","path":"docs"}',
      },
      {
        type: "tool_result",
        call_id: "plugin-call-1",
        tool: "plugin_workspace",
        output: '{"ok":true,"files":["docs/guide.md"]}',
      },
      { type: "compact_started", tokens_before: 180_000, context_window: 200_000 },
      {
        type: "compact",
        summary_text: "authoritative compact handoff",
        cache_epoch: 2,
        tokens_before: 180_000,
        tokens_after: 4_000,
        messages_compacted: 42,
      },
      {
        type: "recoverable_model_failure",
        thread_id: THREAD_ID,
        model_key: "auto",
        source: "agent",
        compacted: true,
        error: { type: "ReadTimeout", message: "模型服务暂时不可用" },
        recommended_actions: ["retry_original", "continue_with_selected_model"],
      },
    ];

    for (const event of events) handleStreamEvent(event, ctx, local);
    saveThreadNow(THREAD_ID, state.segmentsByThread[THREAD_ID]);
    // 流式节流保存仍在途时，最终落盘会排队到它返回之后；等队列排空再读最新 payload。
    await new Promise((resolve) => setTimeout(resolve, 0));

    const { segments: reloaded, migrated } = normalizeLoadedSegments(
      THREAD_ID,
      latestSavedPayload(),
    );
    expect(migrated).toBe(false);
    expect(reloaded.map((segment) => segment.segType)).toEqual([
      "assistant_final",
      "tool_call",
      "tool_result",
      "summary",
      "recoverable_model_failure",
    ]);

    const turns = buildRenderTurns(reloaded);
    const assistantTurn = turns.find((turn) => turn.role === "assistant");
    expect(assistantTurn?.toolCalls).toEqual([
      expect.objectContaining({
        toolCallId: "plugin-call-1",
        toolName: "plugin_workspace",
        input: '{"action":"list_files","path":"docs"}',
        output: '{"ok":true,"files":["docs/guide.md"]}',
      }),
    ]);
    expect(assistantTurn?.parts.map((part) => part.type)).toEqual([
      "tool_call",
      "compact_marker",
      "recoverable_model_failure",
    ]);

    const resumeHistory = buildHistoryFromSegments(reloaded);
    expect(resumeHistory).toHaveLength(1);
    expect(resumeHistory[0]).toMatchObject({
      type: "human",
      role: "user",
      content: expect.stringContaining("authoritative compact handoff"),
    });

    render(
      <AssistantTurnBody
        turn={assistantTurn!}
        selectedModelKey="selected-model"
        onResumeModelFailure={vi.fn()}
      />,
    );
    // 已结束的工具步骤收在「执行过程」折叠里（433afe61），先展开再点步骤行。
    fireEvent.click(screen.getByRole("button", { name: "执行过程 · 1 次工具调用" }));
    // 步骤行按钮里带状态文字标签（运行中 / 成功 / 失败），可访问名是「标签 + 状态」。
    // 纯 JSON 结果不再原样展示给用户（fa846181），步骤行只保留状态、没有可展开的内容。
    expect(screen.getByRole("button", { name: "操作插件工作区成功" })).toBeInTheDocument();
    expect(screen.queryByText(/docs\/guide\.md/)).not.toBeInTheDocument();
    expect(screen.getByText(/压缩摘要已保存/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "原模型重试" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "用当前选择模型继续" })).toBeInTheDocument();
  });

  it("keeps single_call scope through persistence and limits permission actions", () => {
    const { state, ctx, local } = createStreamHarness();
    handleStreamEvent(
      {
        type: "tool_permission_request",
        approval_id: "approval-single",
        tool_name: "shell_execute",
        tool_input: { action_name: "运行命令", command: "pwd" },
        session_key: "shell_execute",
        turn_wide_allowed: true,
        approval_scope: "single_call",
      },
      ctx,
      local,
    );
    saveThreadNow(THREAD_ID, state.segmentsByThread[THREAD_ID]);

    const { segments: reloaded } = normalizeLoadedSegments(THREAD_ID, latestSavedPayload());
    const assistantTurn = buildRenderTurns(reloaded).find((turn) => turn.role === "assistant");
    const onApproveTool = vi.fn();
    render(<AssistantTurnBody turn={assistantTurn!} onApproveTool={onApproveTool} />);

    expect(screen.getByRole("button", { name: "允许本次" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮都允许执行命令" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本轮全部允许" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "允许本次" }));
    expect(onApproveTool).toHaveBeenCalledWith("approval-single", true, "shell_execute", "once");
  });
});
