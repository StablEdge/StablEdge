/**
 * `tool_result` 帧上的 `executed: false`（网关 / 门禁 / 无人值守 / 用户拒绝拦下、工具根本没跑）：
 * 存进结果段 `metadata.executed` → 渲染项 `executed` → `getToolStatus` 判成「未执行」（优先于输出判定），
 * 卡片沿用失败样式、文案是「未执行」；落库回放一致；帧上没有该字段时（执行过的结果、老数据）一切照旧。
 */
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import {
  TOOL_STATUS_FAILED,
  TOOL_STATUS_NOT_EXECUTED,
  TOOL_STATUS_SUCCESS,
} from "../../components/Chat/constants";
import { getToolStatus } from "../../components/Chat/chatCards/toolCallLabels";
import {
  isFailedToolStatus,
  ToolStatusIcon,
} from "../../components/Chat/chatCards/ToolStatusBadges";
import { TerminalToolCard } from "../../components/Chat/chatCards/TerminalToolCall";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { buildRenderTurns, createSegment } from "../renderTurns";
import { createStreamLocalState, type StreamContext } from "./streamSegments";
import { handleToolResult, handleToolStart } from "./streamTool";
import { withExecuted } from "./toolSegmentMetadata";

vi.mock("./fileRefresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fileRefresh")>()),
  scheduleFileMutationRefresh: vi.fn(),
}));
const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../platform/invoke", () => ({ invokeCmd }));

const TID = "thread-1";
const TURN = "turn-assistant-1";
const EXECUTE = JSON.stringify({ action: "execute", command: "npm test" });
const CALL = { tool: "terminal", call_id: "call-1", input: EXECUTE };
const DENIED = "ISSUE_EXEC_CAP_DENIED: 外部任务会话已到执行上限，未执行";
const NOT_EXECUTED_TEXT = "未执行";

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [createSegment(TID, "turn-user-1", 1, "user", "user", "跑")] },
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { ctx, state, local: createStreamLocalState() };
}

function renderedCall(segments: ChatSegment[]) {
  return buildRenderTurns(segments)
    .flatMap((turn) => turn.toolCalls)
    .find((item) => item.toolCallId === CALL.call_id);
}

function streamResult(frame: Record<string, unknown>) {
  const { ctx, state, local } = createCtx();
  handleToolStart(CALL, ctx, local);
  handleToolResult({ ...CALL, ...frame }, ctx, local);
  const segments = state.segmentsByThread[TID];
  const result = segments.find((segment) => segment.segType === "tool_result");
  return { segments, result, call: renderedCall(segments) };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("withExecuted", () => {
  it("only records an explicit false", () => {
    expect(withExecuted(undefined, { executed: false })).toEqual({ executed: false });
    expect(withExecuted({ a: 1 }, { executed: false })).toEqual({ a: 1, executed: false });
    for (const value of [true, undefined, null, 0, "false"]) {
      const metadata = { a: 1 };
      expect(withExecuted(metadata, { executed: value })).toBe(metadata);
    }
  });
});

describe("getToolStatus executed", () => {
  it("executed=false wins over every output-based verdict", () => {
    expect(getToolStatus(DENIED, false, true, false)).toBe(TOOL_STATUS_NOT_EXECUTED);
    expect(getToolStatus("ok", false, false, false)).toBe(TOOL_STATUS_NOT_EXECUTED);
    expect(getToolStatus(undefined, true, true, false)).toBe(TOOL_STATUS_NOT_EXECUTED);
  });

  it("missing or true executed keeps the old verdicts", () => {
    expect(getToolStatus("Error: boom", false, true)).toBe(TOOL_STATUS_FAILED);
    expect(getToolStatus("Error: boom", false, true, true)).toBe(TOOL_STATUS_FAILED);
    expect(getToolStatus("ok", false, true, undefined)).toBe(TOOL_STATUS_SUCCESS);
  });

  it("not executed counts as a failure for styling", () => {
    expect(isFailedToolStatus(TOOL_STATUS_NOT_EXECUTED)).toBe(true);
    expect(isFailedToolStatus(TOOL_STATUS_FAILED)).toBe(true);
    expect(isFailedToolStatus(TOOL_STATUS_SUCCESS)).toBe(false);
  });
});

describe("tool_result executed", () => {
  it("stores executed=false in the result segment and the render item", () => {
    const { result, call } = streamResult({ output: DENIED, executed: false });
    expect(result?.content).toBe(DENIED);
    expect(result?.metadata).toMatchObject({ executed: false });
    expect(call?.executed).toBe(false);
  });

  it("adds nothing for executed results (frame without the field)", () => {
    const { result, call } = streamResult({ output: "[stdout]\nok\n[exit_code: 0]" });
    expect(result?.metadata ?? {}).not.toHaveProperty("executed");
    expect(call).not.toHaveProperty("executed");
  });

  it("replays from persisted metadata like the live stream", () => {
    const { segments } = streamResult({ output: DENIED, executed: false });
    const persisted = JSON.parse(JSON.stringify(segments)) as ChatSegment[];
    const call = renderedCall(persisted);
    expect(call?.executed).toBe(false);
    expect(getToolStatus(call?.output, call?.failed, true, call?.executed)).toBe(
      TOOL_STATUS_NOT_EXECUTED,
    );
  });
});

describe("not executed rendering", () => {
  it("status tag reads 未执行 with the bad tone", () => {
    render(<ToolStatusIcon status={TOOL_STATUS_NOT_EXECUTED} />);
    expect(screen.getByText(NOT_EXECUTED_TEXT)).toHaveAttribute("data-status-tone", "bad");
  });

  it("terminal card shows 未执行 instead of 失败", () => {
    render(
      <TerminalToolCard
        icon={null}
        input={EXECUTE}
        output={DENIED}
        status={TOOL_STATUS_NOT_EXECUTED}
      />,
    );
    expect(screen.getByText(NOT_EXECUTED_TEXT)).toHaveAttribute("data-status-tone", "bad");
    expect(screen.queryByText("失败")).not.toBeInTheDocument();
  });
});
