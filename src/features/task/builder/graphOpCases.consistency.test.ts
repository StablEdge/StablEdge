import { afterEach, describe, expect, it, vi } from "vitest";
import cases from "../__fixtures__/graphOpCases.json";
import { taskGraphToFlow } from "../graphAdapter";
import { BLANK_TASK_GRAPH } from "../taskDefinitionPersist";
import {
  applyTaskGraphOperation,
  taskGraphSnapshot,
  type TaskGraphCanvasState,
} from "./graphOpApplier";

// 同一份用例宿主侧 `src-tauri/src/task_graph/applier_tests.rs` 也跑：两边改图结果逐步一致。
interface SnapshotShape {
  nodes: { id: string; type: string; config: Record<string, unknown> }[];
  edges: { from: string; fromPort: string; to: string; toPort: string }[];
}

function blankState(): TaskGraphCanvasState {
  const { nodes, edges } = taskGraphToFlow(BLANK_TASK_GRAPH);
  return {
    nodes,
    edges,
    meta: { name: "", description: "", scheduleKind: "none", scheduleExpr: "", enabled: true },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("graphOpCases fixture", () => {
  it("replays every step with the expected result or error", () => {
    vi.useFakeTimers();
    vi.setSystemTime(cases.nowMs);
    let state = blankState();
    for (const step of cases.steps) {
      const event = {
        operationId: "op",
        operation: step.operation,
        arguments: step.arguments as Record<string, unknown>,
      };
      if ("error" in step) {
        expect(() => applyTaskGraphOperation(state, event), step.operation).toThrow(step.error);
        continue;
      }
      const applied = applyTaskGraphOperation(state, event);
      expect(applied.result, step.operation).toEqual(step.result);
      state = { nodes: applied.nodes, edges: applied.edges, meta: applied.meta };
    }
    const snapshot = taskGraphSnapshot(state) as unknown as SnapshotShape;
    expect(snapshot.nodes.map((node) => [node.id, node.type])).toEqual(cases.final.nodes);
    expect(snapshot.edges.map((edge) => [edge.from, edge.fromPort, edge.to, edge.toPort])).toEqual(
      cases.final.edges,
    );
    for (const [nodeId, expected] of Object.entries(cases.final.configs)) {
      const node = snapshot.nodes.find((item) => item.id === nodeId);
      expect(node?.config).toMatchObject(expected);
    }
  });
});
