import { describe, expect, it, vi } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { executeFlow } from "./runEngine";
import type { NodeExecutor } from "./types";

const node = (id: string, nodeType = id): Node<WorkflowNodeData> =>
  ({
    id,
    data: {
      nodeType,
      label: id,
      config: {},
      outputData: {},
    },
  }) as Node<WorkflowNodeData>;

const edge = (
  source: string,
  sourcePort: string,
  target: string,
  targetPort = "input",
): Edge<WorkflowEdgeData> => ({
  id: `${source}:${sourcePort}->${target}:${targetPort}`,
  source,
  target,
  sourceHandle: sourcePort,
  targetHandle: targetPort,
  data: { sourcePort, targetPort, dataType: "any", isCycleEdge: false },
});

describe("executeFlow branching", () => {
  it("executes only the active condition branch and propagates skipped state", async () => {
    const statuses: Array<[string, string]> = [];
    const calls: string[] = [];
    const passthrough: NodeExecutor = async (current) => {
      calls.push(current.id);
      return { output: current.id };
    };
    await executeFlow(
      [
        node("start"),
        node("condition"),
        node("trueNode"),
        node("falseNode"),
        node("falseChild"),
        node("join"),
      ],
      [
        edge("start", "trigger", "condition", "data"),
        edge("condition", "true", "trueNode"),
        edge("condition", "false", "falseNode"),
        edge("falseNode", "output", "falseChild"),
        edge("trueNode", "output", "join", "left"),
        edge("falseNode", "output", "join", "right"),
      ],
      () => false,
      (id, status) => statuses.push([id, status]),
      () => {},
      () => {},
      {
        executors: {
          start: async () => ({ trigger: true }),
          condition: async () => ({ true: "yes", __activePorts: ["true"] }),
          trueNode: passthrough,
          falseNode: passthrough,
          falseChild: passthrough,
          join: passthrough,
        },
        fallback: passthrough,
      },
    );

    expect(calls).toEqual(["trueNode", "join"]);
    expect(statuses).toContainEqual(["falseNode", "skipped"]);
    expect(statuses).toContainEqual(["falseChild", "skipped"]);
    expect(statuses).toContainEqual(["join", "success"]);
  });

  it("enforces maxExecutions before invoking a node", async () => {
    const executor = vi.fn(async () => ({ output: true }));
    const statuses: Array<[string, string]> = [];
    await executeFlow(
      [node("single")],
      [],
      () => false,
      (id, status) => statuses.push([id, status]),
      () => {},
      () => {},
      {
        executors: { single: executor },
        fallback: executor,
        maxExecutionsOf: () => 0,
      },
    );
    expect(executor).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toEqual(["single", "error"]);
  });

  it("applies the shared runtime policy to task containers", async () => {
    const current = node("request", "http_request");
    current.data.config = { retry_count: 1 };
    const executor = vi
      .fn<NodeExecutor>()
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValue({ body: "ok" });
    const records: Array<{ container: string; attempts: number }> = [];

    await executeFlow(
      [current],
      [],
      () => false,
      () => {},
      () => {},
      () => {},
      {
        container: "task",
        executors: { http_request: executor },
        fallback: executor,
        policyOf: () => ({ maxAttempts: 2, retryDelayMs: 0 }),
        onNodeRecord: (record) => records.push(record),
      },
    );

    expect(executor).toHaveBeenCalledTimes(2);
    expect(records).toEqual([expect.objectContaining({ container: "task", attempts: 2 })]);
  });
});
