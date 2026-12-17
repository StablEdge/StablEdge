import { describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";
import { createEmptyContainerGraph } from "../../flow/nodes/defs/iteration";
import type { ExecContext } from "../../flow/engine/types";
import { execLoop } from "./loop";

describe("execLoop", () => {
  it("stops when a structured break condition matches", async () => {
    const graph = createEmptyContainerGraph();
    let pass = 0;
    const runSubflow = vi.fn(async () => {
      pass += 1;
      return {
        outputs: new Map([["end", { result: pass }]]),
        cancelled: false,
      };
    });
    const ctx = {
      outputs: new Map(),
      cancelled: () => false,
      updateStatus: vi.fn(),
      updateProgress: vi.fn(),
      log: vi.fn(),
      runSubflow,
    } as unknown as ExecContext;
    const node = {
      id: "loop",
      data: {
        config: {
          logical_operator: "and",
          break_conditions: [{ left: "", operator: "ge", right: "2" }],
          max_loops: 5,
          subgraph: graph,
        },
      },
    } as unknown as Node<WorkflowNodeData>;

    await expect(execLoop(node, {}, ctx)).resolves.toEqual({ output: 2, passes: 2 });
    expect(runSubflow).toHaveBeenCalledTimes(2);
  });
});
