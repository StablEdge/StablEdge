import { act, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Position, type Edge, type FinalConnectionState, type Node } from "@xyflow/react";
import { beforeAll, describe, expect, it } from "vitest";

import { initI18n } from "../../../../i18n";
import type { WorkflowEdgeData, WorkflowNodeData } from "../../../../types/workflow";
import { TASK_NODE_CARD_HALF_HEIGHT, TASK_NODE_CARD_WIDTH } from "./nodePickerConstants";
import { useNodePicker } from "./useNodePicker";
import { useTaskGraphCanvasEditing } from "./useTaskGraphCanvasEditing";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const FLOW_OFFSET = { x: 100, y: 50 };
const screenToFlowPosition = (point: { x: number; y: number }) => ({
  x: point.x - FLOW_OFFSET.x,
  y: point.y - FLOW_OFFSET.y,
});

function node(id: string, nodeType: string): Node<WorkflowNodeData> {
  return {
    id,
    type: "workflowNode",
    position: { x: 0, y: 0 },
    data: {
      nodeType,
      label: nodeType,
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
  };
}

function useHarness(initialNodes: Node<WorkflowNodeData>[]) {
  const editing = useTaskGraphCanvasEditing(
    initialNodes,
    [] as Edge<WorkflowEdgeData>[],
    screenToFlowPosition,
  );
  const picker = useNodePicker({
    nodes: editing.nodes,
    edges: editing.edges,
    setEdges: editing.setEdges,
    addNode: editing.addNode,
    screenToFlowPosition,
    excludedTypes: new Set(["start", "end"]),
  });
  return { editing, picker };
}

function dropState(
  nodeId: string,
  handleId: string,
  type: "source" | "target",
  overrides: Partial<FinalConnectionState> = {},
): FinalConnectionState {
  return {
    isValid: null,
    from: { x: 10, y: 20 },
    fromHandle: {
      id: handleId,
      nodeId,
      type,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      position: Position.Right,
    },
    fromPosition: type === "source" ? Position.Right : Position.Left,
    fromNode: null,
    to: { x: 0, y: 0 },
    toHandle: null,
    toPosition: null,
    toNode: null,
    pointer: { x: 0, y: 0 },
    ...overrides,
  } as FinalConnectionState;
}

const DROP = { clientX: 400, clientY: 300 };
const DROP_FLOW = screenToFlowPosition({ x: DROP.clientX, y: DROP.clientY });

function drop(
  result: { current: ReturnType<typeof useHarness> },
  state: FinalConnectionState,
  event: MouseEvent = new MouseEvent("mouseup", DROP),
) {
  act(() => result.current.picker.onConnectEnd(event, state));
}

describe("useNodePicker: when to open", () => {
  it("opens on a blank drop (isValid === null)", () => {
    const { result } = renderHook(() => useHarness([node("t1", "text_input")]));
    drop(result, dropState("t1", "text", "source"));
    expect(result.current.picker.session).toMatchObject({
      anchor: { x: DROP.clientX, y: DROP.clientY },
      dropFlowPoint: DROP_FLOW,
      origin: { nodeId: "t1", handleId: "text", direction: "forward" },
    });
  });

  it("stays closed over an incompatible port (isValid === false)", () => {
    const { result } = renderHook(() => useHarness([node("t1", "text_input")]));
    drop(result, dropState("t1", "text", "source", { isValid: false }));
    expect(result.current.picker.session).toBeNull();
  });

  it("stays closed when released over a node card", () => {
    const { result } = renderHook(() => useHarness([node("t1", "text_input")]));
    const card = document.createElement("div");
    card.className = "react-flow__node";
    const inner = document.createElement("span");
    card.append(inner);
    document.body.append(card);
    const event = new MouseEvent("mouseup", { ...DROP, bubbles: true });
    inner.dispatchEvent(event);
    drop(result, dropState("t1", "text", "source"), event);
    expect(result.current.picker.session).toBeNull();
    card.remove();
  });

  it("closes on canvas move without creating anything", () => {
    const { result } = renderHook(() => useHarness([node("t1", "text_input")]));
    drop(result, dropState("t1", "text", "source"));
    act(() => result.current.picker.onMoveStart());
    expect(result.current.picker.session).toBeNull();
    expect(result.current.editing.nodes).toHaveLength(1);
    expect(result.current.editing.edges).toHaveLength(0);
  });
});

describe("useNodePicker: select", () => {
  it("forward: adds the node at the drop point and wires origin → first compatible input", () => {
    const { result } = renderHook(() => useHarness([node("t1", "text_input")]));
    drop(result, dropState("t1", "text", "source"));
    act(() => result.current.picker.select("llm"));

    const { nodes, edges, selectedId } = result.current.editing;
    const added = nodes.find((item) => item.data.nodeType === "llm")!;
    expect(added.position).toEqual({ x: DROP_FLOW.x, y: DROP_FLOW.y - TASK_NODE_CARD_HALF_HEIGHT });
    expect(added.selected).toBe(true);
    expect(selectedId).toBe(added.id);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      source: "t1",
      sourceHandle: "text",
      target: added.id,
      targetHandle: "context",
      data: { dataType: "text" },
    });
    expect(result.current.picker.session).toBeNull();
  });

  it("reverse: places the node left of the drop point and wires new output → origin input", () => {
    const { result } = renderHook(() => useHarness([node("l1", "llm")]));
    drop(result, dropState("l1", "context", "target"));
    expect(result.current.picker.session?.origin.direction).toBe("reverse");
    act(() => result.current.picker.select("text_input"));

    const { nodes, edges } = result.current.editing;
    const added = nodes.find((item) => item.data.nodeType === "text_input")!;
    expect(added.position).toEqual({
      x: DROP_FLOW.x - TASK_NODE_CARD_WIDTH,
      y: DROP_FLOW.y - TASK_NODE_CARD_HALF_HEIGHT,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      source: added.id,
      sourceHandle: "text",
      target: "l1",
      targetHandle: "context",
    });
  });

  it("ignores greyed-out candidates", () => {
    const { result } = renderHook(() => useHarness([node("s1", "start")]));
    drop(result, dropState("s1", "trigger", "source"));
    act(() => result.current.picker.select("llm"));
    expect(result.current.editing.nodes).toHaveLength(1);
    expect(result.current.editing.edges).toHaveLength(0);
  });
});

describe("palette add (regression)", () => {
  const pointer = (clientX: number, clientY: number) =>
    ({ clientX, clientY }) as unknown as ReactPointerEvent;
  const release = (clientX: number, clientY: number) =>
    window.dispatchEvent(new MouseEvent("pointerup", { clientX, clientY }));

  it("click (no movement) appends a selected node at the spawn slot", () => {
    const { result } = renderHook(() => useHarness([]));
    act(() => result.current.editing.startPaletteDrag("llm", pointer(10, 10)));
    act(() => release(10, 10));
    const [added] = result.current.editing.nodes;
    expect(added.data.nodeType).toBe("llm");
    expect(added.position).toEqual({ x: 160, y: 120 });
    expect(added.selected).toBe(true);
    expect(result.current.editing.selectedId).toBe(added.id);
    expect(result.current.editing.paletteDrag).toBeNull();
  });

  it("drag onto the canvas drops the node at the pointer", () => {
    const { result } = renderHook(() => useHarness([]));
    result.current.editing.canvasRef.current = {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }),
    } as HTMLDivElement;
    act(() => result.current.editing.startPaletteDrag("code", pointer(10, 10)));
    act(() => release(500, 400));
    expect(result.current.editing.nodes[0].position).toEqual(
      screenToFlowPosition({ x: 500, y: 400 }),
    );
  });

  it("drag released outside the canvas adds nothing", () => {
    const { result } = renderHook(() => useHarness([]));
    act(() => result.current.editing.startPaletteDrag("code", pointer(10, 10)));
    act(() => release(300, 300));
    expect(result.current.editing.nodes).toHaveLength(0);
  });
});
