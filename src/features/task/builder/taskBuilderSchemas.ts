/**
 * 任务节点规格的导出文档（`protocol/node-v1/task-builder-schemas.json` 的真源）。
 *
 * 宿主 Rust 版改图（`src-tauri/src/task_graph/`）不能直接读 TS 的 `NodeSpec`，所以由
 * `scripts/gen-task-builder-schemas.mjs` 把这里算出的文档写成 JSON，Rust 侧 `include_str!`
 * 读入。文档只放改图和换形要用的东西：端口、配置字段（wireKey / persist / builderWritable /
 * 缺省值）、不变式、执行档、显示名的文案键。纯函数，无 IO。
 */
import type { PortDefinition, StartFieldDef } from "../../../types/workflow";
import { computeEffectiveOutputs } from "../../flow/registry/nodeTypes";
import { getBuilderWritableKeys, type NodeSpec } from "../../flow/nodes/defs/nodeSpec";
import { TASK_GRAPH_OPERATION, TASK_NODE_LABEL_KEYS } from "../constants";
import { TASK_NODE_DEFS } from "../nodeRegistry";

/** 文档格式版本；字段语义变了才递增。 */
export const TASK_BUILDER_SCHEMA_VERSION = 1;

/** start 节点自定义字段的类型（`StartFieldDef["type"]` 闭集加 `json`）。 */
const START_FIELD_TYPES = ["text", "paragraph", "select", "number", "checkbox", "json"] as const;
const PROBE_FIELD_ID = "__probe__";

function exportPort(port: PortDefinition): Record<string, unknown> {
  return {
    id: port.id,
    dataType: port.dataType,
    ...(port.elementType ? { elementType: port.elementType } : {}),
    required: port.required,
    cardinality: port.cardinality,
  };
}

function exportNode(spec: NodeSpec): Record<string, unknown> {
  return {
    type: spec.type,
    labelKey: TASK_NODE_LABEL_KEYS[spec.type] ?? null,
    inputs: spec.inputs.map(exportPort),
    outputs: spec.outputs.map(exportPort),
    configSchema: spec.configSchema,
    configFields: Object.fromEntries(
      Object.entries(spec.configFields).map(([key, field]) => [
        key,
        {
          kind: field.kind,
          wireKey: field.wireKey ?? key,
          persist: field.persist !== false,
          builderWritable: field.builderWritable !== false,
          nullable: field.nullable === true,
          default: field.default,
          ...(field.options ? { enum: field.options } : {}),
        },
      ]),
    ),
    builderWritableKeys: getBuilderWritableKeys(spec),
    invariants: spec.invariants ?? {},
    execution: spec.execution ?? "live",
  };
}

/** start 自定义字段类型 → 动态输出口的 dataType（取自 `computeEffectiveOutputs` 本身）。 */
function startFieldDataTypes(): Record<string, string> {
  const start = TASK_NODE_DEFS.find((spec) => spec.type === "start");
  return Object.fromEntries(
    START_FIELD_TYPES.map((type) => {
      const field = { id: PROBE_FIELD_ID, label: PROBE_FIELD_ID, type } as unknown as StartFieldDef;
      const ports = computeEffectiveOutputs(start, { fields: [field] });
      return [type, ports[ports.length - 1]?.dataType ?? "text"];
    }),
  );
}

/** 整份导出文档（键序固定，生成结果可逐字比对）。 */
export function buildTaskBuilderSchemaDocument(): Record<string, unknown> {
  return {
    schemaVersion: TASK_BUILDER_SCHEMA_VERSION,
    operations: TASK_GRAPH_OPERATION,
    startFieldDataTypes: startFieldDataTypes(),
    nodes: TASK_NODE_DEFS.map(exportNode),
  };
}

/** 写盘用的文本：两格缩进、结尾换行。 */
export function renderTaskBuilderSchemaDocument(): string {
  return `${JSON.stringify(buildTaskBuilderSchemaDocument(), null, 2)}\n`;
}
