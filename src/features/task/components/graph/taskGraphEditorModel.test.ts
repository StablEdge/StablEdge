import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";

import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { taskGraphToFlow } from "../../graphAdapter";
import type { TaskGraph } from "../../types";
import {
  buildTaskConnectionEdge,
  commitTaskSubgraph,
  isProtectedTaskNode,
  patchTaskNodeConfig,
  replaceTaskEdge,
  type ParentTaskCanvas,
} from "./taskGraphEditorModel";

function node(id: string, nodeType: string, config: Record<string, unknown> = {}) {
  return {
    id,
    type: "workflowNode",
    position: { x: 0, y: 0 },
    data: { nodeType, label: id, config },
  } as Node<WorkflowNodeData>;
}

describe("taskGraphEditorModel", () => {
  it("构造连接边并按稳定 id 替换重复连接", () => {
    const edge = buildTaskConnectionEdge(
      {
        source: "start",
        sourceHandle: null,
        target: "end",
        targetHandle: null,
      },
      undefined,
    );
    const stale = { ...edge, data: { ...edge.data!, isCycleEdge: true } };

    expect(edge.id).toBe("start:null->end:null");
    expect(edge.data).toMatchObject({
      sourcePort: "trigger",
      targetPort: "trigger",
      dataType: "any",
      isCycleEdge: false,
    });
    expect(replaceTaskEdge([stale], edge)).toEqual([edge]);
  });

  it("只合并目标节点配置且保护 start/end 节点", () => {
    const start = node("start", "start");
    const script = node("script", "script", { runtime: "python", timeout: 10 });
    const updated = patchTaskNodeConfig([start, script], "script", { timeout: 30 });

    expect(updated[0]).toBe(start);
    expect(updated[1]).not.toBe(script);
    expect(updated[1].data.config).toEqual({ runtime: "python", timeout: 30 });
    expect(isProtectedTaskNode(start)).toBe(true);
    expect(isProtectedTaskNode(node("end", "end"))).toBe(true);
    expect(isProtectedTaskNode(script)).toBe(false);
  });

  it("退出子图时仅回写容器配置并恢复父图边", () => {
    const container = node("loop", "loop", { max_iterations: 3 });
    const sibling = node("end", "end");
    const parentEdge = {
      id: "loop->end",
      source: "loop",
      target: "end",
    } as Edge<WorkflowEdgeData>;
    const parent: ParentTaskCanvas = {
      nodes: [container, sibling],
      edges: [parentEdge],
      containerId: "loop",
      label: "Loop",
    };
    const childGraph: TaskGraph = {
      nodes: [
        { id: "start", type: "start" },
        { id: "end", type: "end" },
      ],
      edges: [{ from: "start", fromPort: "trigger", to: "end", toPort: "result" }],
      layout: {},
    };
    const child = taskGraphToFlow(childGraph);
    const committed = commitTaskSubgraph(parent, child.nodes, child.edges);

    expect(committed.edges).toBe(parent.edges);
    expect(committed.nodes[1]).toBe(sibling);
    expect(committed.nodes[0].data.config.max_iterations).toBe(3);
    const subgraph = committed.nodes[0].data.config.subgraph as TaskGraph;
    expect(subgraph.nodes.map(({ id, type }) => ({ id, type }))).toEqual(childGraph.nodes);
    expect(subgraph.edges).toEqual(childGraph.edges);
    expect(subgraph.layout).toEqual({
      start: { x: 40, y: 40 },
      end: { x: 360, y: 40 },
    });
  });
});
