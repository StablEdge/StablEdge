import { describe, expect, it } from "vitest";
import { topoSort } from "./topology";
import type { Node, Edge } from "@xyflow/react";
import type { WorkflowNodeData } from "../../../types/workflow";

const node = (id: string): Node<WorkflowNodeData> => ({
  id,
  type: "x",
  position: { x: 0, y: 0 },
  data: {} as WorkflowNodeData,
});

const edge = (source: string, target: string): Edge => ({
  id: `${source}->${target}`,
  source,
  target,
});

describe("topoSort", () => {
  it("sorts a linear chain in dependency order", () => {
    const nodes = [node("c"), node("a"), node("b")];
    const edges = [edge("a", "b"), edge("b", "c")];
    expect(topoSort(nodes, edges)).toEqual(["a", "b", "c"]);
  });

  it("includes isolated nodes (in-degree 0)", () => {
    const nodes = [node("a"), node("b"), node("isolated")];
    const edges = [edge("a", "b")];
    const order = topoSort(nodes, edges);
    expect(order).toContain("isolated");
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("b"));
  });

  it("orders a diamond graph respecting both legs", () => {
    const nodes = [node("a"), node("b"), node("c"), node("d")];
    const edges = [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")];
    const order = topoSort(nodes, edges);
    expect(order[0]).toBe("a");
    expect(order[order.length - 1]).toBe("d");
    expect(order).toHaveLength(4);
  });

  it("drops cycle members (Kahn's algo cannot order them)", () => {
    const nodes = [node("a"), node("b"), node("c")];
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "a")];
    expect(topoSort(nodes, edges)).toEqual([]);
  });

  it("returns acyclic prefix when only part of graph is cyclic", () => {
    const nodes = [node("seed"), node("a"), node("b")];
    const edges = [edge("seed", "a"), edge("a", "b"), edge("b", "a")];
    const order = topoSort(nodes, edges);
    expect(order).toEqual(["seed"]);
  });
});
