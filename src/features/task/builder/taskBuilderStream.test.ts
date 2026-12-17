import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SSE_AGENT_EVENT,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  SSE_TYPE_ERROR,
} from "../../../platform/events";

const { listenHostEvent } = vi.hoisted(() => ({
  listenHostEvent: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: (...args: unknown[]) => listenHostEvent(...args),
}));

import {
  createStreamLocalState,
  listenTaskBuilderStream,
  parseApproval,
} from "./taskBuilderStream";

describe("listenTaskBuilderStream attention", () => {
  let receive: (event: { payload: Record<string, unknown> }) => void;

  beforeEach(() => {
    listenHostEvent.mockReset().mockImplementation(async (_name, listener) => {
      receive = listener;
      return vi.fn();
    });
  });

  async function setup() {
    const requestAttention = vi.fn();
    const setQuestion = vi.fn();
    const setApproval = vi.fn();
    const settle = vi.fn();
    await listenTaskBuilderStream({
      streamId: "stream-current",
      streamContext: () => null,
      streamLocal: () => createStreamLocalState(),
      operationHandler: () => null,
      setError: vi.fn(),
      setQuestion,
      setApproval,
      requestAttention,
      settle,
    });
    return { requestAttention, setQuestion, setApproval, settle };
  }

  it.each([
    [
      SSE_AGENT_EVENT.ASK_USER_QUESTION,
      { question_id: "question-1", question: "继续吗？", options: [] },
    ],
    [
      SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST,
      { approval_id: "approval-1", tool_name: "shell", tool_input: {} },
    ],
    [SSE_TYPE_DONE, {}],
    [SSE_TYPE_ERROR, { message: "failed" }],
  ])("%s 请求 Builder attention", async (type, extra) => {
    const spies = await setup();

    receive({
      payload: {
        [SSE_STREAM_ID_FIELD]: "stream-current",
        type,
        ...extra,
      },
    });

    expect(spies.requestAttention).toHaveBeenCalledTimes(1);
    if (type === SSE_AGENT_EVENT.ASK_USER_QUESTION) {
      expect(spies.setQuestion).toHaveBeenCalledTimes(1);
      expect(spies.setQuestion.mock.invocationCallOrder[0]).toBeLessThan(
        spies.requestAttention.mock.invocationCallOrder[0],
      );
    }
    if (type === SSE_AGENT_EVENT.TOOL_PERMISSION_REQUEST) {
      expect(spies.setApproval).toHaveBeenCalledTimes(1);
      expect(spies.setApproval.mock.invocationCallOrder[0]).toBeLessThan(
        spies.requestAttention.mock.invocationCallOrder[0],
      );
    }
    if (type === SSE_TYPE_DONE || type === SSE_TYPE_ERROR) {
      expect(spies.settle).toHaveBeenCalledTimes(1);
    }
  });

  it("不带 approval_mode 的卡走通用按钮，不套面板 shell 档位", () => {
    const approval = parseApproval({
      approval_id: "a1",
      tool_name: "text_file",
      tool_input: {},
      session_key: "file_write",
      turn_wide_allowed: true,
    });
    expect(approval.approvalMode).toBeUndefined();
    expect(approval.turnWideAllowed).toBe(true);
    expect(approval.approvalScope).toBeUndefined();
  });

  it("透传 sidecar 下发的档位、总放行与单次范围", () => {
    const approval = parseApproval({
      approval_id: "a2",
      tool_name: "terminal",
      tool_input: { action: "execute" },
      approval_mode: "always",
      turn_wide_allowed: false,
      approval_scope: "single_call",
    });
    expect(approval.approvalMode).toBe("always");
    expect(approval.turnWideAllowed).toBe(false);
    expect(approval.approvalScope).toBe("single_call");
  });

  it("忽略不属于当前 listener 的 stream", async () => {
    const spies = await setup();

    receive({
      payload: {
        [SSE_STREAM_ID_FIELD]: "stream-old",
        type: SSE_TYPE_DONE,
      },
    });

    expect(spies.requestAttention).not.toHaveBeenCalled();
    expect(spies.settle).not.toHaveBeenCalled();
  });
});
