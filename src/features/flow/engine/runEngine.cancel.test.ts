import { describe, expect, it, vi } from "vitest";
import type { Edge, Node } from "@xyflow/react";

// node 环境不初始化 i18n：键名加插值原样输出，断言只看插进去的值。
vi.mock("../../../i18n/t", () => ({
  tTasks: (key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${JSON.stringify(options)}` : key,
}));
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { executeFlow } from "./runEngine";
import { WORKFLOW_LOG_NODE_ID } from "./runEngineLog";
import type { FlowCancelReason, NodeExecutor } from "./types";

const node = (id: string): Node<WorkflowNodeData> =>
  ({
    id,
    data: { nodeType: id, label: `L-${id}`, config: {}, outputData: {} },
  }) as Node<WorkflowNodeData>;

const edge = (source: string, target: string): Edge<WorkflowEdgeData> => ({
  id: `${source}->${target}`,
  source,
  target,
  sourceHandle: "output",
  targetHandle: "input",
  data: { sourcePort: "output", targetPort: "input", dataType: "any", isCycleEdge: false },
});

interface Recorded {
  statuses: Array<[string, string]>;
  logs: Array<[string, string, string]>;
}

async function run(
  executors: Record<string, NodeExecutor>,
  opts: {
    cancelled?: () => boolean;
    cancelReason?: () => FlowCancelReason;
    timeoutMs?: number;
  } = {},
): Promise<Recorded & { failedNodeId?: string; cancelled: boolean }> {
  const statuses: Recorded["statuses"] = [];
  const logs: Recorded["logs"] = [];
  const ids = Object.keys(executors);
  const result = await executeFlow(
    ids.map(node),
    ids.slice(1).map((id, index) => edge(ids[index], id)),
    opts.cancelled ?? (() => false),
    (id, status) => statuses.push([id, status]),
    () => {},
    (id, level, message) => logs.push([id, level, message]),
    {
      executors,
      fallback: async () => ({}),
      policyOf: () => ({ timeoutMs: opts.timeoutMs, maxAttempts: 1, retryDelayMs: 0 }),
    },
    { cancelReason: opts.cancelReason },
  );
  return { statuses, logs, ...result };
}

const lastStatusOf = (statuses: Recorded["statuses"], id: string) =>
  statuses.filter(([nodeId]) => nodeId === id).at(-1)?.[1];

describe("executeFlow 收尾记录", () => {
  it("取消后正常返回的节点记成 cancelled，没跑的节点也记成 cancelled", async () => {
    let cancelled = false;
    const result = await run(
      {
        a: async () => {
          cancelled = true;
          return { output: "done anyway" };
        },
        b: async () => ({ output: "never" }),
      },
      { cancelled: () => cancelled, cancelReason: () => "app_exit" },
    );

    expect(result.cancelled).toBe(true);
    expect(lastStatusOf(result.statuses, "a")).toBe("cancelled");
    expect(lastStatusOf(result.statuses, "b")).toBe("cancelled");
    const flowLog = result.logs.find(([id]) => id === WORKFLOW_LOG_NODE_ID);
    expect(flowLog?.[1]).toBe("info");
    // 原因走 cancelReason，而不是一律写成用户取消。
    expect(result.logs.filter(([id]) => id === "a").at(-1)?.[2]).toContain(
      "engine.cancelReason.app_exit",
    );
    expect(result.logs.filter(([id]) => id === "b").at(-1)?.[2]).toContain(
      "engine.nodeNotRunCancelled",
    );
    expect(flowLog?.[2]).toContain("engine.cancelReason.app_exit");
  });

  it("失败后没跑的节点记 skipped，日志带上 cause 链里的真实原因", async () => {
    const result = await run({
      a: async () => {
        throw new Error("friendly wrapper", {
          cause: Object.assign(new Error("upstream said no"), { code: "MH_UPSTREAM_502" }),
        });
      },
      b: async () => ({ output: "never" }),
    });

    expect(result.failedNodeId).toBe("a");
    expect(lastStatusOf(result.statuses, "a")).toBe("error");
    expect(lastStatusOf(result.statuses, "b")).toBe("skipped");
    const failure = result.logs.find(([id, level]) => id === "a" && level === "error");
    expect(failure?.[2]).toContain("friendly wrapper");
    expect(failure?.[2]).toContain("MH_UPSTREAM_502");
    expect(failure?.[2]).toContain("upstream said no");
    expect(result.logs.at(-1)?.[0]).toBe(WORKFLOW_LOG_NODE_ID);
    expect(result.logs.at(-1)?.[1]).toBe("error");
  });

  it("超时记 timeout，日志写出层级与上限，下游记 skipped", async () => {
    const result = await run(
      {
        a: (_node, _inputs, ctx) =>
          new Promise((_resolve, reject) => {
            ctx.signal?.addEventListener("abort", () => reject(ctx.signal?.reason));
          }),
        b: async () => ({ output: "never" }),
      },
      { timeoutMs: 5 },
    );

    expect(lastStatusOf(result.statuses, "a")).toBe("timeout");
    expect(lastStatusOf(result.statuses, "b")).toBe("skipped");
    const timeoutLog = result.logs.find(([id, level]) => id === "a" && level === "error");
    expect(timeoutLog?.[2]).toContain("engine.nodeTimeout");
    expect(timeoutLog?.[2]).toContain("engine.layer.node");
    expect(result.logs.find(([id]) => id === "b")?.[2]).toContain("engine.nodeNotRunFailed");
  });

  it("开始日志写出超时上限", async () => {
    const result = await run({ a: async () => ({ output: 1 }) }, { timeoutMs: 240_000 });
    expect(result.logs[0]?.[2]).toContain("240s");
  });
});
