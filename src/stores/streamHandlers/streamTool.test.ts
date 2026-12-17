/**
 * 编辑器抢占边界回归。
 *
 * agent 改文件全程不碰编辑器：参数流出、写前审批、写盘完成三个时点都不得打开或
 * 接管分屏。改动本身在对话里看——审批期看确认卡内嵌 diff，落盘后看 `FileToolCallCard`
 * 的行内 mini diff；只有用户主动点开文件，才在行号槽拿到逐块 Keep/Undo。
 *
 * 曾经写前审批会整块接管主编辑分屏，把用户正在看的标签顶掉；这里锁住它不再回来。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../chatState";
import { scheduleFileMutationRefresh } from "./fileRefresh";
import { createStreamLocalState, type StreamContext } from "./streamSegments";
import {
  handleToolDelta,
  handleToolPermissionRequest,
  handleToolResult,
  handleToolStart,
} from "./streamTool";

const editorState = vi.hoisted(() => ({
  openFile: vi.fn(),
  revealRange: vi.fn(),
}));
const streamNotificationState = vi.hoisted(() => ({
  notifyPendingApproval: vi.fn(),
}));

vi.mock("../editorStore", () => ({
  useEditorStore: { getState: () => editorState },
}));

// 刷新本身（重载已开标签 / 拉 git 状态）不在本文件的关注点内，且会打到上面这个
// 假 store 上；只掐掉这一个副作用，`isFileMutationTool` 仍走真实判定。
vi.mock("./fileRefresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fileRefresh")>()),
  scheduleFileMutationRefresh: vi.fn(),
}));
vi.mock("./streamNotifications", () => streamNotificationState);

const TID = "thread-1";
const FILE_EDIT_ARGS = JSON.stringify({ path: "/ws/new.ts", content: "export const x = 1;" });

function createCtx() {
  const state = { segmentsByThread: { [TID]: [] } } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: "turn-assistant-1",
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
  } as unknown as StreamContext;
  return { ctx, state, local: createStreamLocalState() };
}

describe("文件编辑工具与编辑器抢占", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("参数流出与 tool_start 都不抢编辑分屏（不再闪 diff 分栏）", () => {
    const { ctx, state, local } = createCtx();

    handleToolDelta({ name: "file_create", call_id: "call-1", args: FILE_EDIT_ARGS }, ctx, local);
    handleToolStart({ tool: "file_create", call_id: "call-1", input: FILE_EDIT_ARGS }, ctx, local);

    // 工具卡片段照旧落下：对话里的行内 mini diff 就是靠它渲染的。
    expect(state.segmentsByThread[TID].some((s) => s.segType === "tool_call")).toBe(true);
  });

  it("写前审批只落确认卡片段，不接管编辑分屏", () => {
    const { ctx, state } = createCtx();

    handleToolPermissionRequest(
      {
        approval_id: "ap-1",
        tool_name: "file_create",
        tool_input: { path: "/ws/new.ts", content: "export const x = 1;" },
        kind: "file_edit",
        approval_scope: "single_call",
      },
      ctx,
    );

    expect(editorState.openFile).not.toHaveBeenCalled();
    // 确认卡自己带可展开的 diff，所以入参要原样带到片段元数据上。
    const permission = state.segmentsByThread[TID].find((s) => s.segType === "tool_permission");
    expect(permission?.metadata).toMatchObject({
      approvalId: "ap-1",
      toolName: "file_create",
      kind: "file_edit",
      toolInput: { path: "/ws/new.ts", content: "export const x = 1;" },
      approvalScope: "single_call",
    });
    expect(streamNotificationState.notifyPendingApproval).toHaveBeenCalledWith(
      TID,
      "ap-1",
      "file_create",
    );
  });

  it("审批事件的风险等级 / 原因 / 审批模式落到元数据上，缺省时不写键", () => {
    const { ctx, state } = createCtx();

    handleToolPermissionRequest(
      {
        approval_id: "ap-r",
        tool_name: "terminal",
        tool_input: { action: "execute", command: "rm -rf dist" },
        kind: "terminal",
        risk_level: "high",
        risk_reason: "删除目录",
        approval_mode: "standard",
      },
      ctx,
    );
    handleToolPermissionRequest(
      { approval_id: "ap-n", tool_name: "terminal", tool_input: {}, risk_level: "" },
      ctx,
    );

    const [withRisk, without] = state.segmentsByThread[TID].filter(
      (s) => s.segType === "tool_permission",
    );
    expect(withRisk?.metadata).toMatchObject({
      riskLevel: "high",
      riskReason: "删除目录",
      approvalMode: "standard",
    });
    expect(without?.metadata).not.toHaveProperty("riskLevel");
    expect(without?.metadata).not.toHaveProperty("riskReason");
    expect(without?.metadata).not.toHaveProperty("approvalMode");
  });

  it("写盘完成后保持静默：不替用户打开文件", () => {
    const { ctx, local } = createCtx();

    handleToolStart({ tool: "file_create", call_id: "call-w", input: FILE_EDIT_ARGS }, ctx, local);
    handleToolResult({ tool: "file_create", call_id: "call-w", output: "ok" }, ctx, local);

    expect(editorState.openFile).not.toHaveBeenCalled();
    expect(editorState.revealRange).not.toHaveBeenCalled();
    expect(scheduleFileMutationRefresh).toHaveBeenCalledWith("/ws/new.ts");
  });

  it("terminal 命令跑完后触发整树刷新（0.4.0 P1-4：shell 写盘后文件工作区不刷新）", () => {
    const { ctx, local } = createCtx();
    const args = JSON.stringify({
      action: "execute",
      command: "npm run build",
      action_name: "构建",
    });

    handleToolStart({ tool: "terminal", call_id: "call-t", input: args }, ctx, local);
    handleToolResult({ tool: "terminal", call_id: "call-t", output: "exit 0" }, ctx, local);

    // 无法得知命令改了哪些文件，路径为 null 即整树刷新。
    expect(scheduleFileMutationRefresh).toHaveBeenCalledTimes(1);
    expect(scheduleFileMutationRefresh).toHaveBeenCalledWith(null);
  });

  it("terminal read 只读不触发刷新", () => {
    const { ctx, local } = createCtx();
    const args = JSON.stringify({ action: "read", shell_id: "s1" });

    handleToolStart({ tool: "terminal", call_id: "call-r", input: args }, ctx, local);
    handleToolResult({ tool: "terminal", call_id: "call-r", output: "status=running" }, ctx, local);

    expect(scheduleFileMutationRefresh).not.toHaveBeenCalled();
  });

  it("插件工具沿用通用段并按 call_id 持久化配对", () => {
    const { ctx, state, local } = createCtx();
    const input = '{"worker_id":"ocr","method":"scan","params":{}}';

    handleToolDelta({ name: "plugin_worker", call_id: "call-plugin", args: "" }, ctx, local);
    handleToolStart({ tool: "plugin_worker", call_id: "call-plugin", input }, ctx, local);
    handleToolResult(
      { tool: "plugin_worker", call_id: "call-plugin", output: '{"ok":true}' },
      ctx,
      local,
    );

    const segments = state.segmentsByThread[TID];
    expect(segments.map((segment) => segment.segType)).toEqual(["tool_call", "tool_result"]);
    expect(segments[0]).toMatchObject({
      toolCallId: "call-plugin",
      toolName: "plugin_worker",
      content: input,
    });
    expect(segments[1]).toMatchObject({
      toolCallId: "call-plugin",
      toolName: "plugin_worker",
      content: '{"ok":true}',
    });
  });

  it("延迟调用：段落保留外层调用，刷新按真实工具", () => {
    const { ctx, state, local } = createCtx();
    const outer = JSON.stringify({ name: "file_create", arguments: JSON.parse(FILE_EDIT_ARGS) });

    handleToolDelta({ name: "call_deferred_tool", call_id: "call-d", args: outer }, ctx, local);
    handleToolStart(
      { tool: "file_create", call_id: "call-d", input: FILE_EDIT_ARGS, deferred: true },
      ctx,
      local,
    );
    handleToolResult({ tool: "file_create", call_id: "call-d", output: "ok" }, ctx, local);

    const [call] = state.segmentsByThread[TID].filter((s) => s.segType === "tool_call");
    expect(call).toMatchObject({ toolName: "call_deferred_tool", content: outer });
    expect(scheduleFileMutationRefresh).toHaveBeenCalledWith("/ws/new.ts");
  });

  it("延迟调用没收到流式入参时由 tool_start 还原外层调用", () => {
    const { ctx, state, local } = createCtx();

    handleToolStart(
      { tool: "file_create", call_id: "call-n", input: FILE_EDIT_ARGS, deferred: true },
      ctx,
      local,
    );

    const [call] = state.segmentsByThread[TID];
    expect(call.toolName).toBe("call_deferred_tool");
    expect(JSON.parse(call.content)).toEqual({
      name: "file_create",
      arguments: JSON.parse(FILE_EDIT_ARGS),
    });
  });

  it("重复 tool_result 帧按 assistant turn + call_id 原位更新", () => {
    const { ctx, state, local } = createCtx();
    handleToolStart(
      {
        tool: "file_read",
        call_id: "call-stable",
        input: "{}",
        model_iteration_id: "iter-1",
      },
      ctx,
      local,
    );
    handleToolResult(
      { tool: "file_read", call_id: "call-stable", output: "first", event_id: "event-1" },
      ctx,
      local,
    );
    handleToolResult(
      { tool: "file_read", call_id: "call-stable", output: "second", event_id: "event-1" },
      ctx,
      local,
    );

    const results = state.segmentsByThread[TID].filter(
      (segment) => segment.segType === "tool_result",
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ content: "second", modelIterationId: "iter-1" });
  });
});
