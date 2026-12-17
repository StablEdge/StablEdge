import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import {
  SSE_REASON_ABORTED,
  SSE_REASON_FIELD,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../../platform/events";
import {
  NodeRuntimeCancelledError,
  NodeRuntimeTimeoutError,
} from "../../graph-nodes/runtime/nodeRuntime";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(async () => undefined),
  startAgentStream: vi.fn(),
  listener: null as ((event: { payload: unknown }) => void) | null,
}));

vi.mock("../../../i18n/t", () => ({
  tTasks: (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${JSON.stringify(options)}` : key,
}));
vi.mock("../../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../../api/agent/startAgentStream", () => ({
  startAgentStream: mocks.startAgentStream,
}));
vi.mock("../../../platform/listen", () => ({
  listenHostEvent: async (_event: string, handler: (event: { payload: unknown }) => void) => {
    mocks.listener = handler;
    return () => {};
  },
}));

const { driveHiddenThread } = await import("./agentStream");

const STREAM = "task-run-1-agent_1-stream";
const emit = (frame: Record<string, unknown>) =>
  mocks.listener?.({ payload: { [SSE_STREAM_ID_FIELD]: STREAM, ...frame } });

function request(signal?: AbortSignal) {
  return {
    threadId: "task-run-1-agent_1",
    streamId: STREAM,
    prompt: "hi",
    modelKey: "m1",
    allowedTools: [],
    unattendedProfile: "read-only" as const,
    signal,
  };
}

const hooks = () => ({ onProgress: vi.fn(), log: vi.fn() });

beforeEach(() => {
  mocks.invokeCmd.mockClear();
  mocks.startAgentStream.mockReset();
});

describe("driveHiddenThread", () => {
  it("宿主自己中止这一轮（done reason=aborted）记取消，不算成功", async () => {
    mocks.startAgentStream.mockImplementation(async () => {
      emit({ type: SSE_TYPE_DONE, [SSE_REASON_FIELD]: SSE_REASON_ABORTED });
    });
    const h = hooks();
    await expect(driveHiddenThread(request(), h)).rejects.toBeInstanceOf(NodeRuntimeCancelledError);
    expect(h.log).toHaveBeenCalledWith("warn", expect.any(String));
  });

  it("运行时超时：向宿主发 abort，并以运行时给的超时错误结束", async () => {
    const controller = new AbortController();
    mocks.startAgentStream.mockImplementation(async () => {
      controller.abort(new NodeRuntimeTimeoutError(240_000));
    });
    const h = hooks();
    await expect(driveHiddenThread(request(controller.signal), h)).rejects.toMatchObject({
      layer: "node",
      limitMs: 240_000,
    });
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AGENT_ABORT_STREAM, {
      streamId: STREAM,
      reason: "task_timeout",
    });
  });

  it("任务被取消：abort 带 task_cancel，宿主不记成用户停止", async () => {
    const controller = new AbortController();
    mocks.startAgentStream.mockImplementation(async () => {
      controller.abort();
    });
    await expect(driveHiddenThread(request(controller.signal), hooks())).rejects.toBeDefined();
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.AGENT_ABORT_STREAM, {
      streamId: STREAM,
      reason: "task_cancel",
    });
  });

  it("服务端某层超时的错误帧记成带层级的超时，并把字段写进日志", async () => {
    mocks.startAgentStream.mockImplementation(async () => {
      emit({
        type: SSE_TYPE_ERROR,
        code: "UPSTREAM_TIMEOUT",
        message: "read timed out",
        layer: "upstream",
        limit_ms: 240_000,
        elapsed_ms: 240_100,
      });
    });
    const h = hooks();
    await expect(driveHiddenThread(request(), h)).rejects.toMatchObject({
      layer: "upstream",
      limitMs: 240_000,
    });
    const logged = String(h.log.mock.calls.find(([level]) => level === "error")?.[1]);
    expect(logged).toContain("UPSTREAM_TIMEOUT");
    expect(logged).toContain("elapsed=240100ms");
  });

  it("普通错误帧保留 code，正常 done 返回正文", async () => {
    mocks.startAgentStream.mockImplementation(async () => {
      emit({ type: SSE_TYPE_ERROR, code: "QUOTA_EXHAUSTED", message: "no quota" });
    });
    await expect(driveHiddenThread(request(), hooks())).rejects.toMatchObject({
      code: "QUOTA_EXHAUSTED",
      message: "no quota",
    });

    mocks.startAgentStream.mockImplementation(async () => {
      emit({ type: "token", content: "ok" });
      emit({ type: SSE_TYPE_DONE });
    });
    await expect(driveHiddenThread(request(), hooks())).resolves.toMatchObject({ text: "ok" });
  });
});
