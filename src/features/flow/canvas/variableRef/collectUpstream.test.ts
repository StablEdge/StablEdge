import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import type { PortDefinition, WorkflowNodeData } from "../../../../types/workflow";
import { collectUpstreamVariables } from "./collectUpstream";

const node = (id: string, nodeType = "step"): Node<WorkflowNodeData> => ({
  id,
  type: "workflowNode",
  position: { x: 0, y: 0 },
  data: {
    nodeType,
    label: id.toUpperCase(),
    config: {},
    runStatus: "idle",
    progress: 0,
    passCount: 0,
    durationMs: null,
    tokenCount: null,
    inputData: {},
    outputData: {},
    outputAssets: [],
    error: null,
  },
});

const edge = (source: string, target: string): Edge => ({
  id: `${source}->${target}`,
  source,
  target,
});

const portsByType: Record<string, PortDefinition[]> = {
  start: [
    {
      id: "trigger",
      label: "Trigger",
      dataType: "trigger",
      cardinality: "single",
      required: false,
    },
    {
      id: "query",
      label: "Query",
      dataType: "text",
      cardinality: "single",
      required: false,
    },
  ],
  step: [
    {
      id: "result",
      label: "Result",
      dataType: "object",
      cardinality: "single",
      required: false,
    },
  ],
};

const getOutputs = (nodeType: string) => portsByType[nodeType] ?? [];

describe("collectUpstreamVariables", () => {
  it("walks all transitive upstream nodes in breadth-first order", () => {
    const options = collectUpstreamVariables(
      "current",
      [node("first"), node("second"), node("current")],
      [edge("first", "second"), edge("second", "current")],
      getOutputs,
    );

    expect(options.map((option) => option.ref)).toEqual(["{{second.result}}", "{{first.result}}"]);
  });

  it("includes start fields without a direct edge and skips trigger ports", () => {
    const options = collectUpstreamVariables(
      "current",
      [node("start", "start"), node("current")],
      [],
      getOutputs,
    );

    expect(options).toMatchObject([
      {
        nodeId: "start",
        portId: "query",
        dataType: "text",
        ref: "{{start.query}}",
      },
    ]);
    expect(options.some((option) => option.portId === "trigger")).toBe(false);
  });

  it("deduplicates converging upstream branches", () => {
    const options = collectUpstreamVariables(
      "current",
      [node("shared"), node("left"), node("right"), node("current")],
      [
        edge("shared", "left"),
        edge("shared", "right"),
        edge("left", "current"),
        edge("right", "current"),
      ],
      getOutputs,
    );

    expect(options.filter((option) => option.nodeId === "shared")).toHaveLength(1);
  });
});
