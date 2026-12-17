/* ── 数据类型 ── */

/*
 * 端口类型没有后端对位物：Rust 与 Python 都不存在 DataType 枚举，`TaskEdge` 不带 dataType
 * （加载时由端口定义重算），`protocol/node-v1/node-spec.schema.json` 把端口标成裸 `object`
 * 且 `registry.json` 的 `input_ports` / `output_ports` 全为空数组。**端口真源在前端**，
 * 到 F7 让节点包声明端口时才会上移到 Host。
 */

/**
 * 端口数据类型闭集。**扩展节点不得引入新取值**——类型集不闭合则端口兼容性不可判定，
 * `Record<DataType, string>` 那类全覆盖映射也无法穷举（见 `docs/F1-DataType选型决策.md` §10）。
 *
 * `structured` / `asset_list` 是已废弃的旧字面量，不在本联合类型内：存量视频图的边上还
 * 带着它们，由 `parseDataType` 读时归一化为 `object` / `list<any>`。
 */
export type DataType =
  | "text"
  | "number"
  | "boolean"
  | "object"
  | "image"
  | "video"
  | "audio"
  | "file"
  | "list"
  | "any"
  | "trigger";

export interface PortDefinition {
  id: string;
  label: string;
  dataType: DataType;
  /**
   * 容器元素类型，**仅当 `dataType === "list"` 时有意义**，其余情况必须缺省。
   * 不支持嵌套（`elementType` 不可为 `"list"`），因为端口兼容性判定要保持 O(1) 可解释。
   */
  elementType?: Exclude<DataType, "list">;
  /** 端口扇入度（能否多条边汇入），与"值本身是数组"正交——后者由 `elementType` 表达。 */
  cardinality: "single" | "list";
  required: boolean;
}

/* ── 节点类型注册表条目 ── */

export interface NodeTypeDefinition {
  type: string;
  label: string;
  category: "input" | "ai" | "process" | "control" | "output" | "utility";
  icon: string; // lucide icon name
  inputs: PortDefinition[];
  outputs: PortDefinition[];
  configSchema: Record<string, unknown>;
  maxExecutions: number;
}

/* ── Start 节点自定义字段 ── */

export type StartFieldType = "text" | "paragraph" | "select" | "number" | "checkbox";

export interface StartFieldDef {
  id: string;
  label: string;
  type: StartFieldType;
  required: boolean;
  defaultValue: unknown;
  placeholder?: string;
  options?: string[];
  maxLength?: number;
}

/* ── 画布节点数据 ── */

export type NodeRunStatus =
  | "idle"
  | "queued"
  | "running"
  | "success"
  | "error"
  | "skipped"
  | "waiting_approval";

export interface WorkflowNodeData extends Record<string, unknown> {
  nodeType: string;
  label: string;
  config: Record<string, unknown>;
  runStatus: NodeRunStatus;
  progress: number;
  passCount: number;
  durationMs: number | null;
  tokenCount: number | null;
  inputData: Record<string, unknown>;
  outputData: Record<string, unknown>;
  outputAssets: AssetRef[];
  error: string | null;
  /**
   * 配置期问题（当前只有失效的 `{{id.port}}` 引用），编辑时就该看见，不用等运行。
   * 由画布推导后写入，不落盘。
   */
  configIssues?: string[];
  /** JSON snapshot of config at the time of last successful execution */
  lastRunConfigJSON?: string;
}

/* ── 画布边数据 ── */

export interface WorkflowEdgeData extends Record<string, unknown> {
  sourcePort: string;
  targetPort: string;
  dataType: DataType;
  isCycleEdge: boolean;
}

/* ── 资产 ── */

export interface AssetRef {
  id: string;
  type: "image" | "video" | "audio" | "text" | "subtitle";
  path: string;
  thumbnailPath?: string;
  name: string;
  mimeType?: string;
  fileSize?: number;
}

/* ── 执行日志 ── */

export interface ExecutionLogEntry {
  timestamp: number;
  level: "info" | "warn" | "error" | "debug";
  nodeId: string;
  message: string;
  details?: Record<string, unknown>;
}
