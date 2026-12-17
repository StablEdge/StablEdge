import { describe, expect, it } from "vitest";
import { TASK_GRAPH_OPERATION } from "../constants";
import { taskGraphToFlow } from "../graphAdapter";
import type { TaskGraph, TaskMetaForm } from "../types";
import { applyTaskGraphOperation, type TaskGraphCanvasState } from "./graphOpApplier";

const meta: TaskMetaForm = {
  name: "test",
  description: "",
  scheduleKind: "none",
  scheduleExpr: "",
  enabled: false,
};

const baseState = (): TaskGraphCanvasState => {
  const graph: TaskGraph = {
    nodes: [
      { type: "start", id: "start" },
      { type: "end", id: "end" },
    ],
    edges: [],
    layout: {},
  };
  return { ...taskGraphToFlow(graph), meta };
};

const operation = (name: string, args: Record<string, unknown> = {}) => ({
  operationId: "op-1",
  operation: name,
  arguments: args,
});

describe("applyTaskGraphOperation", () => {
  it("添加节点并按 after 自动连接", () => {
    const result = applyTaskGraphOperation(
      baseState(),
      operation(TASK_GRAPH_OPERATION.ADD_NODE, {
        node_type: "script",
        config: { sourceDraft: "print('ok')" },
        after: "start",
      }),
    );
    const script = result.nodes.find((node) => node.data.nodeType === "script");
    expect(script?.data.config.sourceDraft).toBe("print('ok')");
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0].source).toBe("start");
    expect(result.edges[0].target).toBe(script?.id);
  });

  it("拒绝删除 start/end 锚点", () => {
    expect(() =>
      applyTaskGraphOperation(
        baseState(),
        operation(TASK_GRAPH_OPERATION.REMOVE_NODE, { node_id: "start" }),
      ),
    ).toThrow("不可删除");
  });

  it("拒绝节点 schema 之外的配置字段", () => {
    expect(() =>
      applyTaskGraphOperation(
        baseState(),
        operation(TASK_GRAPH_OPERATION.ADD_NODE, {
          node_type: "script",
          config: { unexpected: true },
        }),
      ),
    ).toThrow("未知配置字段");
  });

  it("拒绝形成环路", () => {
    const withFirst = applyTaskGraphOperation(
      baseState(),
      operation(TASK_GRAPH_OPERATION.ADD_NODE, {
        node_type: "script",
        config: {},
      }),
    );
    const firstId = String(withFirst.result.nodeId);
    const withSecond = applyTaskGraphOperation(
      withFirst,
      operation(TASK_GRAPH_OPERATION.ADD_NODE, {
        node_type: "script",
        config: {},
      }),
    );
    const secondId = String(withSecond.result.nodeId);
    const connected = applyTaskGraphOperation(
      withSecond,
      operation(TASK_GRAPH_OPERATION.CONNECT, {
        from_node: firstId,
        from_port: "trigger",
        to_node: secondId,
        to_port: "trigger",
      }),
    );
    expect(() =>
      applyTaskGraphOperation(
        connected,
        operation(TASK_GRAPH_OPERATION.CONNECT, {
          from_node: secondId,
          from_port: "trigger",
          to_node: firstId,
          to_port: "trigger",
        }),
      ),
    ).toThrow("形成环");
  });

  it("更新任务元信息并返回最新快照", () => {
    const updated = applyTaskGraphOperation(
      baseState(),
      operation(TASK_GRAPH_OPERATION.SET_TASK_META, {
        name: "daily report",
        schedule: { kind: "daily", expr: "09:00", enabled: true },
      }),
    );
    expect(updated.meta.name).toBe("daily report");
    expect(updated.meta.scheduleKind).toBe("daily");

    const snapshot = applyTaskGraphOperation(updated, operation(TASK_GRAPH_OPERATION.SNAPSHOT));
    expect(snapshot.result.meta).toEqual(updated.meta);
  });

  it("monthly 前缀 expr 原样透传，不被拒绝或改写", () => {
    const updated = applyTaskGraphOperation(
      baseState(),
      operation(TASK_GRAPH_OPERATION.SET_TASK_META, {
        schedule: { kind: "daily", expr: "monthly:31@3@09:00", enabled: true },
      }),
    );
    expect(updated.meta.scheduleKind).toBe("daily");
    expect(updated.meta.scheduleExpr).toBe("monthly:31@3@09:00");
  });
});
