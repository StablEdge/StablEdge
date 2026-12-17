import { describe, expect, it } from "vitest";
import { evaluateConditionOperator, execCondition } from "./condition";
import type { WorkflowNodeData } from "../../../../types/workflow";
import type { Node } from "@xyflow/react";

describe("condition operator evaluator", () => {
  it("supports text, collection, emptiness and numeric operators", () => {
    expect(evaluateConditionOperator("contains", "stable edge", "edge")).toBe(true);
    expect(evaluateConditionOperator("not_contains", ["a", "b"], "c")).toBe(true);
    expect(evaluateConditionOperator("empty", [], "")).toBe(true);
    expect(evaluateConditionOperator("not_empty", { ok: true }, "")).toBe(true);
    expect(evaluateConditionOperator("ge", "10", "9")).toBe(true);
    expect(evaluateConditionOperator("lt", "bad", "9")).toBe(false);
  });

  it("combines clauses and resolves output references without eval", async () => {
    const node = {
      id: "condition",
      data: {
        nodeType: "condition",
        config: {
          logical_operator: "and",
          conditions: [
            { left: "{{source.count}}", operator: "gt", right: "3" },
            { left: "", operator: "contains", right: "ready" },
          ],
        },
      },
    } as unknown as Node<WorkflowNodeData>;
    const outputs = new Map([["source", { count: 4 }]]);
    const result = await execCondition(
      node,
      { data: "ready now" },
      {
        outputs,
        cancelled: () => false,
        updateStatus: () => {},
        updateProgress: () => {},
        log: () => {},
      },
    );
    expect(result).toEqual({
      true: "ready now",
      __activePorts: ["true"],
    });
  });

  it("routes an empty clause list to true", async () => {
    const node = {
      id: "condition",
      data: {
        nodeType: "condition",
        config: { logical_operator: "and", conditions: [] },
      },
    } as unknown as Node<WorkflowNodeData>;
    const result = await execCondition(
      node,
      { data: 1 },
      {
        outputs: new Map(),
        cancelled: () => false,
        updateStatus: () => {},
        updateProgress: () => {},
        log: () => {},
      },
    );
    expect(result.__activePorts).toEqual(["true"]);
  });
});
