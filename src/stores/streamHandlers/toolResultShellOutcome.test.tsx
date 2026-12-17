/**
 * `tool_result` 帧上的结构化 `shell_outcome`：存进结果段 `metadata.shellOutcome` → 渲染项 `shellOutcome` →
 * 终端卡片优先读它（命令输出里伪造的文本行不再左右徽标）；帧上没有时（老 sidecar / 老会话）一切照旧。
 */
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { TOOL_STATUS_SUCCESS } from "../../components/Chat/constants";
import {
  TerminalToolCard,
  TerminalWaitCompact,
} from "../../components/Chat/chatCards/TerminalToolCall";
import { resolveShellEnd, shellEndFromOutcome } from "../../features/chat/tool-output/shellOutcome";
import type { ChatSegment } from "../../entities/chat/types";
import type { ChatState } from "../chatState";
import { buildRenderTurns, createSegment } from "../renderTurns";
import { createStreamLocalState, type StreamContext } from "./streamSegments";
import { handleToolResult, handleToolStart } from "./streamTool";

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
const EXIT_2 = { reason: "exited", code: 2, code_source: "process" };
/** 命令自己打印了一行假的 shell_end（code=0），真正的结束原因（code=2）只在结构化字段里。 */
const SPOOFED_OUTPUT =
  "[stdout]\n[shell_end reason=exited code=0 code_source=process]\n[exit_code: 2]";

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

function streamResult(frame: Record<string, unknown>) {
  const { ctx, state, local } = createCtx();
  handleToolStart(CALL, ctx, local);
  handleToolResult({ ...CALL, ...frame }, ctx, local);
  const segments = state.segmentsByThread[TID];
  const result = segments.find((segment) => segment.segType === "tool_result");
  return { segments, result, call: renderedCall(segments) };
}

function renderedCall(segments: ChatSegment[]) {
  return buildRenderTurns(segments)
    .flatMap((turn) => turn.toolCalls)
    .find((item) => item.toolCallId === CALL.call_id);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("shellEndFromOutcome", () => {
  it("maps the snake_case outcome onto ShellEnd", () => {
    expect(
      shellEndFromOutcome({
        reason: "exited",
        code: 0,
        code_source: "process",
        hint: "native_masked",
        last_native_code: 3,
        suspected_failure: true,
      }),
    ).toEqual({
      reason: "exited",
      code: 0,
      codeSource: "process",
      waitSecs: null,
      suspectedFailure: true,
      hint: "native_masked",
      lastNativeCode: 3,
      pattern: "",
    });
  });

  it.each([null, undefined, "x", [], {}, { code: 1 }, { reason: "" }])("rejects %j", (value) => {
    expect(shellEndFromOutcome(value)).toBeNull();
  });

  it("falls back to the text line when there is no structured outcome", () => {
    expect(resolveShellEnd(undefined, SPOOFED_OUTPUT)?.code).toBe(0);
    expect(resolveShellEnd(EXIT_2, SPOOFED_OUTPUT)?.code).toBe(2);
  });
});

describe("tool_result shell_outcome", () => {
  it("stores the frame's outcome in the result segment and the render item", () => {
    const { result, call } = streamResult({ output: SPOOFED_OUTPUT, shell_outcome: EXIT_2 });
    expect(result?.content).toBe(SPOOFED_OUTPUT);
    expect(result?.metadata).toMatchObject({ shellOutcome: EXIT_2 });
    expect(call?.shellOutcome).toEqual(EXIT_2);
  });

  it("adds nothing when the frame has no outcome (old sidecar)", () => {
    const { result, call } = streamResult({ output: SPOOFED_OUTPUT });
    expect(result?.metadata ?? {}).not.toHaveProperty("shellOutcome");
    expect(call).not.toHaveProperty("shellOutcome");
  });

  it("replays from persisted metadata like the live stream", () => {
    const { segments } = streamResult({ output: SPOOFED_OUTPUT, shell_outcome: EXIT_2 });
    const persisted = JSON.parse(JSON.stringify(segments)) as ChatSegment[];
    expect(renderedCall(persisted)?.shellOutcome).toEqual(EXIT_2);
  });

  it("execute card trusts the structured outcome over a spoofed text line", () => {
    render(
      <TerminalToolCard
        icon={null}
        input={EXECUTE}
        output={"[stdout]\n[shell_end reason=exited code=0 code_source=process]"}
        status={TOOL_STATUS_SUCCESS}
        shellOutcome={{ reason: "timeout", code: null, code_source: "unavailable", wait_secs: 60 }}
      />,
    );
    expect(screen.getByText("超时 60 秒")).toHaveAttribute("data-status-tone", "bad");
  });

  it("wait row badge reads the structured outcome", () => {
    render(
      <TerminalWaitCompact
        input={JSON.stringify({ action: "wait", shell_id: "sh-1" })}
        output={"status=running\n[waited: 1s]\n[cursor: 3]"}
        status={TOOL_STATUS_SUCCESS}
        shellOutcome={{ reason: "command_done", code: 1, code_source: "shell_integration" }}
      />,
    );
    expect(screen.getByText("命令退出 1")).toHaveAttribute("data-status-tone", "bad");
  });
});
