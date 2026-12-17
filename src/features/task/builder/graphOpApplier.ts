import type { Edge, Node } from "@xyflow/react";
import type { PortDefinition, WorkflowEdgeData, WorkflowNodeData } from "../../../types/workflow";
import { canConnect, inferEdgeDataType, wouldCreateCycle } from "../../flow/canvas/connectionRules";
import {
  buildNodeDefaultConfig as buildDefaultConfigFromSpec,
  getBuilderWritableKeys,
} from "../../flow/nodes/defs/nodeSpec";
import { TASK_GRAPH_OPERATION } from "../constants";
import { taskNodeLabel } from "../graphAdapter";
import { getTaskEffectiveOutputs, getTaskNodeSpec, getTaskNodeTypeDef } from "../nodeRegistry";
import type { TaskMetaForm } from "../types";

export interface TaskGraphOperationEvent {
  operationId: string;
  operation: string;
  arguments: Record<string, unknown>;
}

export interface TaskGraphCanvasState {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge<WorkflowEdgeData>[];
  meta: TaskMetaForm;
}

export interface TaskGraphOperationApplied extends TaskGraphCanvasState {
  result: Record<string, unknown>;
}

const NODE_POSITION_STEP = 48;
const NODE_POSITION_BASE = 160;
const TASK_SCHEDULE_KINDS = new Set(["none", "interval", "daily"]);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function buildTaskNodeDefaultConfig(nodeType: string): Record<string, unknown> {
  const spec = getTaskNodeSpec(nodeType);
  return spec ? buildDefaultConfigFromSpec(spec) : {};
}

export function taskNodeBuilderWritableKeys(nodeType: string): string[] {
  const spec = getTaskNodeSpec(nodeType);
  return spec ? getBuilderWritableKeys(spec) : [];
}

export function validateConfigKeys(nodeType: string, config: Record<string, unknown>): void {
  const spec = getTaskNodeSpec(nodeType);
  if (!spec) throw new Error(`未知任务节点类型：${nodeType}`);
  const allowed = new Set(getBuilderWritableKeys(spec));
  const unknownKeys = Object.keys(config).filter((key) => !allowed.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`节点 ${nodeType} 包含未知配置字段：${unknownKeys.join(", ")}`);
  }
  if (config.subgraph !== undefined) validateBuilderSubgraph(config.subgraph);
}

function validateBuilderSubgraph(value: unknown): void {
  const graph = asRecord(value);
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error("subgraph 必须包含 nodes 与 edges 数组");
  }
  const types = graph.nodes.map((node) => asString(asRecord(node).type));
  if (!types.includes("start") || !types.includes("end")) {
    throw new Error("subgraph 必须包含 start / end");
  }
  const forbidden = types.find((type) => ["iteration", "loop", "human_review"].includes(type));
  if (forbidden) throw new Error(`subgraph 暂不支持 ${forbidden} 节点`);
}

function snapshot(state: TaskGraphCanvasState): Record<string, unknown> {
  return {
    meta: state.meta,
    nodes: state.nodes.map((node) => ({
      id: node.id,
      type: node.data.nodeType,
      config: node.data.config,
    })),
    edges: state.edges.map((edge) => ({
      from: edge.source,
      fromPort: edge.sourceHandle ?? edge.data?.sourcePort ?? "",
      to: edge.target,
      toPort: edge.targetHandle ?? edge.data?.targetPort ?? "",
    })),
  };
}

function findPort(
  nodes: Node<WorkflowNodeData>[],
  nodeId: string,
  portId: string,
  direction: "in" | "out",
): PortDefinition | undefined {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return undefined;
  const ports =
    direction === "out"
      ? getTaskEffectiveOutputs(node.data.nodeType, node.data.config)
      : (getTaskNodeTypeDef(node.data.nodeType)?.inputs ?? []);
  return ports.find((port) => port.id === portId);
}

function connect(
  state: TaskGraphCanvasState,
  args: Record<string, unknown>,
): TaskGraphOperationApplied {
  const source = asString(args.from_node);
  const sourcePort = asString(args.from_port);
  const target = asString(args.to_node);
  const targetPort = asString(args.to_port);
  const output = findPort(state.nodes, source, sourcePort, "out");
  const input = findPort(state.nodes, target, targetPort, "in");
  if (!source || !target || !canConnect(output, input)) {
    throw new Error("节点或端口不存在，或端口类型不兼容");
  }
  if (wouldCreateCycle(source, target, state.edges)) {
    throw new Error("连接会形成环，任务图首期仅支持无环图");
  }
  const id = `${source}:${sourcePort}->${target}:${targetPort}`;
  const edge: Edge<WorkflowEdgeData> = {
    id,
    type: "dataFlowEdge",
    source,
    sourceHandle: sourcePort,
    target,
    targetHandle: targetPort,
    data: {
      sourcePort,
      targetPort,
      dataType: inferEdgeDataType(output),
      isCycleEdge: false,
    },
  };
  return {
    ...state,
    edges: [...state.edges.filter((item) => item.id !== id), edge],
    result: { edgeId: id },
  };
}

export function applyTaskGraphOperation(
  state: TaskGraphCanvasState,
  event: TaskGraphOperationEvent,
): TaskGraphOperationApplied {
  const args = event.arguments;
  switch (event.operation) {
    case TASK_GRAPH_OPERATION.SNAPSHOT:
      return { ...state, result: snapshot(state) };
    case TASK_GRAPH_OPERATION.ADD_NODE: {
      const nodeType = asString(args.node_type);
      const def = getTaskNodeTypeDef(nodeType);
      const spec = getTaskNodeSpec(nodeType);
      if (!def) throw new Error(`未知任务节点类型：${nodeType}`);
      const config = asRecord(args.config);
      validateConfigKeys(nodeType, config);
      if (spec?.invariants?.unique && state.nodes.some((node) => node.data.nodeType === nodeType)) {
        throw new Error(`${nodeType} 节点只能存在一个`);
      }
      const id = `${nodeType}_${Date.now().toString(36)}_${state.nodes.length}`;
      const offset = state.nodes.length * NODE_POSITION_STEP;
      const node: Node<WorkflowNodeData> = {
        id,
        type: "workflowNode",
        position: {
          x: NODE_POSITION_BASE + offset,
          y: NODE_POSITION_BASE + offset,
        },
        deletable: !spec?.invariants?.anchor,
        data: {
          nodeType,
          label: taskNodeLabel(nodeType),
          config: {
            ...buildTaskNodeDefaultConfig(nodeType),
            ...config,
          },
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
      let next: TaskGraphOperationApplied = {
        ...state,
        nodes: [...state.nodes, node],
        result: { nodeId: id },
      };
      const after = asString(args.after);
      if (after) {
        const previous = state.nodes.find((item) => item.id === after);
        const fromPort = previous
          ? getTaskEffectiveOutputs(previous.data.nodeType, previous.data.config)[0]?.id
          : undefined;
        const toPort = def.inputs[0]?.id;
        if (fromPort && toPort) {
          next = connect(next, {
            from_node: after,
            from_port: fromPort,
            to_node: id,
            to_port: toPort,
          });
          next.result = { nodeId: id, connectedAfter: after };
        }
      }
      return next;
    }
    case TASK_GRAPH_OPERATION.REMOVE_NODE: {
      const nodeId = asString(args.node_id);
      const node = state.nodes.find((item) => item.id === nodeId);
      if (!node) throw new Error(`节点不存在：${nodeId}`);
      if (getTaskNodeSpec(node.data.nodeType)?.invariants?.anchor) {
        throw new Error("start / end 结构锚点不可删除");
      }
      return {
        ...state,
        nodes: state.nodes.filter((item) => item.id !== nodeId),
        edges: state.edges.filter((edge) => edge.source !== nodeId && edge.target !== nodeId),
        result: { nodeId },
      };
    }
    case TASK_GRAPH_OPERATION.UPDATE_NODE_CONFIG: {
      const nodeId = asString(args.node_id);
      const current = state.nodes.find((item) => item.id === nodeId);
      if (!current) throw new Error(`节点不存在：${nodeId}`);
      const patch = asRecord(args.patch);
      validateConfigKeys(current.data.nodeType, patch);
      return {
        ...state,
        nodes: state.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                data: {
                  ...node.data,
                  config: {
                    ...node.data.config,
                    ...patch,
                  },
                },
              }
            : node,
        ),
        result: { nodeId },
      };
    }
    case TASK_GRAPH_OPERATION.CONNECT:
      return connect(state, args);
    case TASK_GRAPH_OPERATION.DISCONNECT: {
      const source = asString(args.from_node);
      const sourcePort = asString(args.from_port);
      const target = asString(args.to_node);
      const targetPort = asString(args.to_port);
      const edges = state.edges.filter(
        (edge) =>
          !(
            edge.source === source &&
            edge.sourceHandle === sourcePort &&
            edge.target === target &&
            edge.targetHandle === targetPort
          ),
      );
      if (edges.length === state.edges.length) {
        throw new Error("未找到指定连接");
      }
      return { ...state, edges, result: { removed: true } };
    }
    case TASK_GRAPH_OPERATION.SET_TASK_META: {
      const schedule = asRecord(args.schedule);
      if (
        schedule.kind !== undefined &&
        (typeof schedule.kind !== "string" || !TASK_SCHEDULE_KINDS.has(schedule.kind))
      ) {
        throw new Error("schedule.kind 必须是 none、interval 或 daily");
      }
      const meta: TaskMetaForm = {
        ...state.meta,
        ...(typeof args.name === "string" ? { name: args.name } : {}),
        ...(typeof args.description === "string" ? { description: args.description } : {}),
        ...(schedule.kind === "none" || schedule.kind === "interval" || schedule.kind === "daily"
          ? { scheduleKind: schedule.kind }
          : {}),
        ...(typeof schedule.expr === "string" ? { scheduleExpr: schedule.expr } : {}),
        ...(typeof schedule.enabled === "boolean" ? { enabled: schedule.enabled } : {}),
      };
      return { ...state, meta, result: { meta } };
    }
    default:
      throw new Error(`不支持的 Task Builder 操作：${event.operation}`);
  }
}

export function taskGraphSnapshot(state: TaskGraphCanvasState): Record<string, unknown> {
  return snapshot(state);
}
