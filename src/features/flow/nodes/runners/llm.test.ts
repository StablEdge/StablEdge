import type { Node } from "@xyflow/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowNodeData } from "../../../../types/workflow";
import { useModelStore } from "../../../../stores/modelStore";
import { NodeRuntimeTimeoutError } from "../../../graph-nodes/runtime/nodeRuntime";
import type { ExecContext } from "../../engine/types";
import { execLlm } from "./llm";

const streamPostAgent = vi.fn();

vi.mock("../../../../i18n/t", () => ({
  tTasks: (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${JSON.stringify(options)}` : key,
}));

vi.mock("../../../../api/client", () => ({
  apiClient: {
    ensureFreshToken: () => Promise.resolve(),
    streamPostAgent: (path: string, body: unknown, signal?: AbortSignal) =>
      streamPostAgent(path, body, signal),
  },
}));

/** 一条只有终态的 SSE 流，够 runner 走完而不产生任何文本。 */
function emptyStream() {
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: () => Promise.resolve({ done: true, value: undefined }),
      }),
    },
  };
}

function llmNode(config: Record<string, unknown>) {
  return {
    id: "llm-1",
    data: { config: { model: "claude-sonnet", prompt: "hi", ...config } },
  } as unknown as Node<WorkflowNodeData>;
}

const ctx = {
  outputs: new Map(),
  log: () => undefined,
  updateProgress: () => undefined,
} as unknown as ExecContext;

const sentParams = () =>
  (streamPostAgent.mock.calls.at(-1)?.[1] as { params: Record<string, unknown> }).params;

beforeEach(() => {
  streamPostAgent.mockReset();
  streamPostAgent.mockReturnValue(Promise.resolve(emptyStream()));
  useModelStore.setState({
    models: [
      {
        key: "claude-sonnet",
        label: "Sonnet",
        displayName: "Sonnet",
        thinkingEfforts: [{ id: "medium", display_name: "Medium", is_default: true }],
        defaultThinkingEffortId: "medium",
      },
    ],
  });
});

describe("execLlm 额度幂等键", () => {
  it("每次请求都携带稳定 UUID 形态的 attempt_id", async () => {
    await execLlm(llmNode({}), {}, ctx);
    const body = streamPostAgent.mock.calls.at(-1)?.[1] as { attempt_id: string };
    expect(body.attempt_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });
});

/** 一条只带一个错误帧的 SSE 流。 */
function errorStream(frame: Record<string, unknown>) {
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n`);
  let sent = false;
  return {
    ok: true,
    body: {
      getReader: () => ({
        read: () => {
          if (sent) return Promise.resolve({ done: true, value: undefined });
          sent = true;
          return Promise.resolve({ done: false, value: bytes });
        },
      }),
    },
  };
}

describe("execLlm 超时与取消", () => {
  it("把运行时的 signal 交给请求", async () => {
    const controller = new AbortController();
    await execLlm(llmNode({}), {}, { ...ctx, signal: controller.signal });
    expect(streamPostAgent.mock.calls.at(-1)?.[2]).toBe(controller.signal);
  });

  it("服务端分层超时不包成「请求未能完成」，而是带层级的超时", async () => {
    streamPostAgent.mockReturnValue(
      Promise.resolve(
        errorStream({
          type: "error",
          code: "MH_TIMEOUT",
          message: "gateway timed out",
          layer: "mh",
          limit_ms: 240_000,
        }),
      ),
    );
    const log = vi.fn();
    const failure = execLlm(llmNode({}), {}, { ...ctx, log });
    await expect(failure).rejects.toBeInstanceOf(NodeRuntimeTimeoutError);
    await expect(failure).rejects.toMatchObject({ layer: "mh", limitMs: 240_000 });
    expect(String(log.mock.calls.find(([, level]) => level === "error")?.[2])).toContain(
      "MH_TIMEOUT",
    );
  });

  it("普通失败保留 cause，成功时写结束日志", async () => {
    streamPostAgent.mockReturnValue(
      Promise.resolve(errorStream({ type: "error", code: "BAD_REQUEST", message: "nope" })),
    );
    const failure = execLlm(llmNode({}), {}, ctx);
    await expect(failure).rejects.toMatchObject({
      cause: expect.objectContaining({ httpStatus: 200 }),
    });

    streamPostAgent.mockReturnValue(Promise.resolve(emptyStream()));
    const log = vi.fn();
    await execLlm(llmNode({}), {}, { ...ctx, log });
    expect(log).toHaveBeenLastCalledWith("llm-1", "info", expect.any(String));
  });
});

describe("execLlm 模型准入", () => {
  it.each(["", "auto", "missing-model"])("rejects model %j before requesting", async (model) => {
    await expect(execLlm(llmNode({ model }), {}, ctx)).rejects.toThrow();
    expect(streamPostAgent).not.toHaveBeenCalled();
  });
});

describe("execLlm 的深度思考开关", () => {
  it("auto 档沿用模型默认强度", async () => {
    await execLlm(llmNode({ thinking: "auto" }), {}, ctx);
    expect(sentParams()).toMatchObject({ thinking: "enabled", reasoning_effort: "medium" });
  });

  it("关闭档显式下发 disabled，而不是省略字段", async () => {
    // 省略 `thinking` 等于"交给模型默认"，会思考的模型照样思考——那样这个开关等于没接。
    await execLlm(llmNode({ thinking: "off", reasoning_effort: "medium" }), {}, ctx);
    expect(sentParams().thinking).toBe("disabled");
    expect(sentParams().reasoning_effort).toBeUndefined();
  });

  it("老图没有这个字段时行为不变", async () => {
    await execLlm(llmNode({}), {}, ctx);
    expect(sentParams()).toMatchObject({ thinking: "enabled", reasoning_effort: "medium" });
  });
});
