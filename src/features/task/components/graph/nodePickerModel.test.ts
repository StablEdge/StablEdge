import type { Edge, FinalConnectionState, Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";

import type { WorkflowNodeData } from "../../../../types/workflow";
import { getTaskNodeTypeDef } from "../../nodeRegistry";
import {
  buildNodePickerGroups,
  describeNodePickerHint,
  resolveNodePickerOrigin,
  type NodePickerCandidate,
  type NodePickerOrigin,
} from "./nodePickerCandidates";
import {
  buildPickedConnection,
  clientPointOf,
  filterNodePickerGroups,
  firstEnabledType,
  flattenNodePickerGroups,
  isPickedConnectionValid,
  pickedNodePosition,
  shouldOpenNodePicker,
  stepEnabledType,
} from "./nodePickerModel";

const MAIN_EXCLUDED = new Set(["start", "end"]);
const SUBGRAPH_EXCLUDED = new Set(["start", "end", "iteration", "loop", "human_review"]);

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

function inputPort(nodeType: string, portId: string) {
  return getTaskNodeTypeDef(nodeType)!.inputs.find((port) => port.id === portId)!;
}

function outputPort(nodeType: string, portId: string) {
  return getTaskNodeTypeDef(nodeType)!.outputs.find((port) => port.id === portId)!;
}

function candidateOf(groups: ReturnType<typeof buildNodePickerGroups>, type: string) {
  return flattenNodePickerGroups(groups).find((candidate) => candidate.type === type);
}

const handle = (type: "source" | "target") =>
  ({ id: "text", nodeId: "n1", type }) as FinalConnectionState["fromHandle"];

describe("shouldOpenNodePicker", () => {
  it("opens only when the drop snapped to nothing (isValid === null)", () => {
    const base = { fromHandle: handle("source"), toNode: null };
    expect(shouldOpenNodePicker({ ...base, isValid: null }, null)).toBe(true);
    expect(shouldOpenNodePicker({ ...base, isValid: false }, null)).toBe(false);
    expect(shouldOpenNodePicker({ ...base, isValid: true }, null)).toBe(false);
  });

  it("does not open when dropped on a node card", () => {
    const state = { fromHandle: handle("source"), isValid: null, toNode: null };
    const onNode = { closest: () => ({}) } as unknown as EventTarget;
    const onPane = { closest: () => null } as unknown as EventTarget;
    expect(shouldOpenNodePicker(state, onNode)).toBe(false);
    expect(shouldOpenNodePicker(state, onPane)).toBe(true);
    const toNode = node("n2", "llm") as unknown as FinalConnectionState["toNode"];
    expect(shouldOpenNodePicker({ ...state, toNode }, null)).toBe(false);
  });

  it("does not open without a from handle", () => {
    expect(shouldOpenNodePicker({ fromHandle: null, isValid: null, toNode: null }, null)).toBe(
      false,
    );
  });
});

describe("clientPointOf", () => {
  it("reads mouse and touch coordinates", () => {
    expect(clientPointOf({ clientX: 3, clientY: 4 } as MouseEvent)).toEqual({ x: 3, y: 4 });
    const touch = { changedTouches: [{ clientX: 5, clientY: 6 }] } as unknown as TouchEvent;
    expect(clientPointOf(touch)).toEqual({ x: 5, y: 6 });
  });
});

describe("resolveNodePickerOrigin", () => {
  const nodes = [node("t1", "text_input"), node("l1", "llm")];

  it("maps a source handle to forward and a target handle to reverse", () => {
    const forward = resolveNodePickerOrigin(nodes, {
      id: "text",
      nodeId: "t1",
      type: "source",
    } as FinalConnectionState["fromHandle"]);
    expect(forward).toMatchObject({ nodeId: "t1", handleId: "text", direction: "forward" });
    expect(forward?.port.dataType).toBe("text");

    const reverse = resolveNodePickerOrigin(nodes, {
      id: "context",
      nodeId: "l1",
      type: "target",
    } as FinalConnectionState["fromHandle"]);
    expect(reverse).toMatchObject({ nodeId: "l1", handleId: "context", direction: "reverse" });
  });

  it("returns null for unknown handles", () => {
    const unknown = {
      id: "nope",
      nodeId: "t1",
      type: "source",
    } as FinalConnectionState["fromHandle"];
    expect(resolveNodePickerOrigin(nodes, unknown)).toBeNull();
    expect(resolveNodePickerOrigin(nodes, null)).toBeNull();
  });
});

describe("buildNodePickerGroups", () => {
  const fromTrigger = { direction: "forward" as const, port: outputPort("start", "trigger") };
  const fromText = { direction: "forward" as const, port: outputPort("text_input", "text") };

  it("greys out llm and iteration when dragged from a trigger", () => {
    const groups = buildNodePickerGroups(fromTrigger, MAIN_EXCLUDED);
    const llm = candidateOf(groups, "llm");
    expect(llm?.port).toBeNull();
    expect(llm?.portTypes).toEqual(["text", "object", "image"]);
    expect(candidateOf(groups, "iteration")?.port).toBeNull();
    expect(candidateOf(groups, "text_input")?.port?.id).toBe("trigger");
  });

  it("connects llm on its context port when dragged from text", () => {
    const groups = buildNodePickerGroups(fromText, MAIN_EXCLUDED);
    expect(candidateOf(groups, "llm")?.port?.id).toBe("context");
  });

  it("keeps palette grouping and excludes start / end", () => {
    const groups = buildNodePickerGroups(fromText, MAIN_EXCLUDED);
    expect(groups.map((group) => group.labelKey)).toEqual([
      "palette.io",
      "palette.exec",
      "palette.control",
    ]);
    expect(candidateOf(groups, "start")).toBeUndefined();
    expect(candidateOf(groups, "end")).toBeUndefined();
  });

  it("reuses the subgraph exclusions", () => {
    const groups = buildNodePickerGroups(fromText, SUBGRAPH_EXCLUDED);
    for (const type of ["iteration", "loop", "human_review"]) {
      expect(candidateOf(groups, type)).toBeUndefined();
    }
  });

  it("never offers blocked media nodes", () => {
    const groups = buildNodePickerGroups(fromText, MAIN_EXCLUDED, [
      { labelKey: "palette.exec", types: ["image_gen", "video_gen", "llm"] },
    ]);
    expect(flattenNodePickerGroups(groups).map((candidate) => candidate.type)).toEqual(["llm"]);
  });

  it("filters reverse candidates by their outputs", () => {
    const reverse = { direction: "reverse" as const, port: inputPort("llm", "context") };
    const groups = buildNodePickerGroups(reverse, MAIN_EXCLUDED);
    expect(candidateOf(groups, "text_input")?.port?.id).toBe("text");
    expect(candidateOf(groups, "code")?.port?.id).toBe("output");
    const iteration = candidateOf(groups, "iteration");
    expect(iteration?.port).toBeNull();
    expect(iteration?.portTypes).toEqual(["list", "number"]);
  });
});

describe("describeNodePickerHint", () => {
  const translate = (key: string, options?: Record<string, string>) =>
    options ? `${key}(${Object.values(options).join(",")})` : key;
  const groups = buildNodePickerGroups(
    { direction: "forward", port: outputPort("start", "trigger") },
    MAIN_EXCLUDED,
  );

  it("names the target port or the required types", () => {
    expect(describeNodePickerHint(candidateOf(groups, "text_input")!, "forward", translate)).toBe(
      "graph.nodePicker.connectTo(port.trigger)",
    );
    expect(describeNodePickerHint(candidateOf(groups, "llm")!, "forward", translate)).toBe(
      "graph.nodePicker.requires(graph.nodePicker.type.text / graph.nodePicker.type.object / graph.nodePicker.type.image)",
    );
    expect(describeNodePickerHint(candidateOf(groups, "llm")!, "reverse", translate)).toMatch(
      /^graph\.nodePicker\.provides/,
    );
  });
});

describe("filter and keyboard helpers", () => {
  const groups = buildNodePickerGroups(
    { direction: "forward", port: outputPort("text_input", "text") },
    MAIN_EXCLUDED,
  );
  const labels: Record<string, string> = { iteration: "迭代", loop: "循环" };
  const labelOf = (type: string) => labels[type] ?? type;

  it("filters by translated name and drops empty groups", () => {
    const filtered = filterNodePickerGroups(groups, " 迭代 ", labelOf);
    expect(filtered).toHaveLength(1);
    expect(flattenNodePickerGroups(filtered).map((candidate) => candidate.type)).toEqual([
      "iteration",
    ]);
    expect(filterNodePickerGroups(groups, "zzz", labelOf)).toEqual([]);
  });

  const item = (type: string, enabled: boolean): NodePickerCandidate => ({
    type,
    icon: undefined,
    port: enabled ? outputPort("text_input", "text") : null,
    portTypes: [],
  });
  const items = [item("a", false), item("b", true), item("c", false), item("d", true)];

  it("skips disabled items and wraps around", () => {
    expect(firstEnabledType(items)).toBe("b");
    expect(stepEnabledType(items, "b", 1)).toBe("d");
    expect(stepEnabledType(items, "d", 1)).toBe("b");
    expect(stepEnabledType(items, "b", -1)).toBe("d");
    expect(stepEnabledType(items, null, -1)).toBe("d");
    expect(stepEnabledType([item("x", false)], null, 1)).toBeNull();
  });
});

describe("placement and connection", () => {
  it("aligns the input port (forward) or output port (reverse) with the drop point", () => {
    expect(pickedNodePosition({ x: 100, y: 200 }, "forward")).toEqual({ x: 100, y: 158 });
    expect(pickedNodePosition({ x: 100, y: 200 }, "reverse")).toEqual({ x: -160, y: 158 });
  });

  const forward: NodePickerOrigin = {
    nodeId: "t1",
    handleId: "text",
    direction: "forward",
    port: outputPort("text_input", "text"),
  };
  const reverse: NodePickerOrigin = {
    nodeId: "l1",
    handleId: "context",
    direction: "reverse",
    port: inputPort("llm", "context"),
  };

  it("wires origin → new node forward and new node → origin in reverse", () => {
    const down = buildPickedConnection(forward, "new", inputPort("llm", "context"));
    expect(down.connection).toEqual({
      source: "t1",
      sourceHandle: "text",
      target: "new",
      targetHandle: "context",
    });
    expect(down.sourcePort.id).toBe("text");

    const up = buildPickedConnection(reverse, "new", outputPort("text_input", "text"));
    expect(up.connection).toEqual({
      source: "new",
      sourceHandle: "text",
      target: "l1",
      targetHandle: "context",
    });
    expect(up.targetPort.id).toBe("context");
  });

  it("applies the same type and cycle checks as manual connections", () => {
    const picked = buildPickedConnection(forward, "l1", inputPort("llm", "context"));
    expect(isPickedConnectionValid(picked, [])).toBe(true);
    const back = { id: "e", source: "l1", target: "t1" } as Edge;
    expect(isPickedConnectionValid(picked, [back])).toBe(false);
    const mismatch = buildPickedConnection(forward, "x", inputPort("iteration", "items"));
    expect(isPickedConnectionValid(mismatch, [])).toBe(false);
  });
});
