import { describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { createEmptyContainerGraph } from "../../flow/nodes/defs/iteration";
import type { ExecContext } from "../../flow/engine/types";
import { execIteration } from "./iteration";

describe("execIteration", () => {
  it("runs the child graph once per item and collects end results", async () => {
    const graph = createEmptyContainerGraph();
    const runSubflow = vi.fn(async (_nodes, _edges, options) => ({
      outputs: new Map([["end", { result: options.startInputs.item }]]),
      cancelled: false,
    }));
    const ctx = {
      outputs: new Map(),
      cancelled: () => false,
      updateStatus: vi.fn(),
      updateProgress: vi.fn(),
      log: vi.fn(),
      runSubflow,
    } as unknown as ExecContext;
    const node = {
      id: "iteration",
      data: {
        config: {
          items: "",
          max_iterations: 10,
          error_strategy: "terminate",
          subgraph: graph,
        },
      },
    } as unknown as Node<WorkflowNodeData>;

    await expect(execIteration(node, { items: ["a", "b"] }, ctx)).resolves.toEqual({
      results: ["a", "b"],
      count: 2,
    });
    expect(runSubflow).toHaveBeenCalledTimes(2);
  });
});
