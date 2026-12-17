import { act, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import type { ChatState } from "../../../../stores/chatState";
import { createSegment } from "../../../../stores/renderTurns";
import {
  createStreamLocalState,
  handleStreamEvent,
  type StreamContext,
} from "../../../../stores/streamHandlers";
import { McpToolCallCard } from "./McpToolCallCard";
import { mcpCallPatch, useMcpCallStore } from "./mcpCallState";
import { MCP_CALL_STATE_MAX_ENTRIES } from "./mcpCallConstants";

vi.mock("../../../../stores/chatPersistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../stores/chatPersistence")>()),
  scheduleStreamingSave: vi.fn(),
}));
vi.mock("../../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-mcp";
const TURN = "turn-mcp";
const STREAM = "stream-mcp";
const CALL = "c1";
const NAME = "mcp__fs__read_file";
const BASE = { tool_call_id: CALL, name: NAME, server: "fs", tool: "read_file" };

function streamCtx(): StreamContext {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, TURN, 1, "assistant", "assistant_final", "")] },
    activeThreadId: TID,
    streamingByThread: { [TID]: { streamId: STREAM, turnId: TURN } },
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    errorNoticeByThread: {},
    isStreaming: true,
  } as unknown as ChatState;
  return {
    threadId: TID,
    streamId: STREAM,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
}

function emit(frame: Record<string, unknown>) {
  act(() => handleStreamEvent(frame, streamCtx(), createStreamLocalState()));
}

function renderCard(output?: string, status: "running" | "success" | "failed" = "running") {
  return render(
    <McpToolCallCard
      icon={null}
      toolName={NAME}
      toolCallId={CALL}
      input="{}"
      output={output}
      status={status}
    />,
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useMcpCallStore.getState().reset();
});

describe("mcp_tool_* 帧更新工具卡", () => {
  it("started → progress 显示百分比与说明 → finished 显示耗时", () => {
    emit({ type: "mcp_tool_started", ...BASE, request_id: "r1" });
    renderCard();
    expect(useMcpCallStore.getState().calls[CALL]?.phase).toBe("running");
    emit({ type: "mcp_tool_progress", ...BASE, progress: 3, total: 4, message: "正在\u200b下载" });
    expect(screen.getByText("75% · 正在下载")).toBeTruthy();
    emit({ type: "mcp_tool_progress", ...BASE, progress: 7 });
    expect(screen.getByText("已完成 7")).toBeTruthy();
    emit({ type: "mcp_tool_finished", ...BASE, status: "ok", duration_ms: 1530 });
    expect(screen.getByText("耗时 1.5 秒")).toBeTruthy();
    expect(screen.queryByText(/已完成/)).toBeNull();
  });

  it("finished 带错误码：结果未到也按错误码给文案并标失败", () => {
    renderCard();
    emit({
      type: "mcp_tool_finished",
      ...BASE,
      status: "error",
      duration_ms: 20,
      code: "LOCAL_MCP_UNTRUSTED",
    });
    expect(
      screen.getByText("fs · read_file 失败：连接器待信任，需要先在设置里确认启用"),
    ).toBeTruthy();
    expect(screen.getByTestId("mcp-tool-card").dataset.mcpCode).toBe("LOCAL_MCP_UNTRUSTED");
    expect(screen.getByRole("button", { name: "去设置" })).toBeTruthy();
  });

  it("未登记的错误码走通用文案", () => {
    renderCard();
    emit({ type: "mcp_tool_finished", ...BASE, status: "error", code: "LOCAL_MCP_NEW_THING" });
    expect(
      screen.getByText("fs · read_file 失败：MCP 调用失败（LOCAL_MCP_NEW_THING）"),
    ).toBeTruthy();
  });

  it("truncated 在成功时显示「结果已截断」", () => {
    emit({ type: "mcp_tool_started", ...BASE });
    emit({ type: "mcp_tool_finished", ...BASE, status: "ok", duration_ms: 5, truncated: true });
    renderCard("<mcp-result>part</mcp-result>", "success");
    expect(screen.getByText("结果已截断")).toBeTruthy();
  });

  it("安全档关时宿主直接放行：标「未开安全确认，自动放行」", () => {
    emit({ type: "mcp_tool_started", ...BASE });
    emit({
      type: "mcp_tool_finished",
      ...BASE,
      status: "ok",
      duration_ms: 5,
      safety_auto_allowed: true,
    });
    renderCard("<mcp-result>ok</mcp-result>", "success");
    expect(screen.getByText("未开安全确认，自动放行")).toBeTruthy();
    expect(useMcpCallStore.getState().calls[CALL]?.safetyAutoAllowed).toBe(true);
  });

  it("普通放行与非 true 的标记都不显示自动放行", () => {
    emit({ type: "mcp_tool_finished", ...BASE, status: "ok", safety_auto_allowed: "yes" });
    renderCard("<mcp-result>ok</mcp-result>", "success");
    expect(screen.queryByText("未开安全确认，自动放行")).toBeNull();
    expect(screen.queryByText("按连接器放行")).toBeNull();
  });

  it("服务器级始终允许放行：标「按服务器放行」，非 true 不标", () => {
    emit({ type: "mcp_tool_finished", ...BASE, status: "ok", server_rule_allowed: true });
    renderCard("<mcp-result>ok</mcp-result>", "success");
    expect(screen.getByText("按连接器放行")).toBeTruthy();
    expect(useMcpCallStore.getState().calls[CALL]?.serverRuleAllowed).toBe(true);
    emit({ type: "mcp_tool_finished", ...BASE, status: "ok", server_rule_allowed: 1 });
    expect(useMcpCallStore.getState().calls[CALL]?.serverRuleAllowed).toBe(false);
  });

  it("没有调用状态（历史回放）时与原来一致", () => {
    renderCard("<mcp-result>ok</mcp-result>", "success");
    expect(screen.getByText("fs · read_file")).toBeTruthy();
    expect(screen.queryByText(/耗时/)).toBeNull();
    expect(screen.queryByText("结果已截断")).toBeNull();
  });
});

describe("mcpCallPatch 缩窄外部数据", () => {
  it("缺 call id、未知帧、非数字进度都被丢弃", () => {
    expect(mcpCallPatch("mcp_tool_started", { name: NAME })).toBeNull();
    expect(mcpCallPatch("tool_start", BASE)).toBeNull();
    expect(mcpCallPatch("mcp_tool_progress", { ...BASE, progress: "3" })).toBeNull();
  });

  it("未知 status 按 error；ok 时不保留错误码；负耗时忽略", () => {
    const store = useMcpCallStore.getState();
    store.apply("mcp_tool_finished", { ...BASE, status: "weird", duration_ms: -1 });
    expect(useMcpCallStore.getState().calls[CALL]).toMatchObject({
      status: "error",
      durationMs: null,
    });
    store.apply("mcp_tool_finished", { ...BASE, status: "ok", code: "LOCAL_MCP_X" });
    expect(useMcpCallStore.getState().calls[CALL]?.code).toBeNull();
  });

  it("结束后迟到的进度帧不覆盖", () => {
    const store = useMcpCallStore.getState();
    store.apply("mcp_tool_finished", { ...BASE, status: "ok" });
    store.apply("mcp_tool_progress", { ...BASE, progress: 1, total: 2 });
    expect(useMcpCallStore.getState().calls[CALL]?.progress).toBeNull();
  });

  it("超过上限丢最早的调用", () => {
    const store = useMcpCallStore.getState();
    for (let i = 0; i <= MCP_CALL_STATE_MAX_ENTRIES; i += 1) {
      store.apply("mcp_tool_started", { ...BASE, tool_call_id: `c-${i}` });
    }
    const calls = useMcpCallStore.getState().calls;
    expect(Object.keys(calls)).toHaveLength(MCP_CALL_STATE_MAX_ENTRIES);
    expect(calls["c-0"]).toBeUndefined();
    expect(calls[`c-${MCP_CALL_STATE_MAX_ENTRIES}`]).toBeTruthy();
  });
});
