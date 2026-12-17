/**
 * 任务中心场景域类型（设计 §6.3）。
 *
 * wire 类型一律 `import type` 自 `src/generated/commands.ts`（T4 不手抄、
 * 不 any）；本文件只追加**纯前端**的表单 / 视图形状。
 */
export type {
  AgentNodeConfig,
  ImageGenNodeConfig,
  NotifyNodeConfig,
  RemoteNodeConfig,
  ScriptNodeConfig,
  ScriptRuntime,
  TaskDefinition,
  TaskEdge,
  TaskGraph,
  TaskListItem,
  TaskNode,
  TaskNodeLayout,
  TaskNodeExecResult,
  TaskNodeRun,
  TaskRunArtifact,
  TaskRunIndexEntry,
  TaskRunRecord,
  TaskRunStatus,
  TaskSchedule,
  TaskTrigger,
  VideoGenNodeConfig,
} from "../../generated/commands";

/** 无人值守权限档（与 sidecar `unattended_policy.py` 常量对齐，设计 §9.2）。 */
export type UnattendedProfile = "read-only" | "workspace-write" | "full";

/** 任务设置面板的调度形态：`none` = 仅手动触发。 */
export type ScheduleFormKind = "none" | "interval" | "daily";

/**
 * 画布编辑会话的任务级元信息表单（名称 / 描述 / 调度）。
 * 图结构本体走 ReactFlow 本地态，节点配置直接写 node.data.config。
 */
export interface TaskMetaForm {
  name: string;
  description: string;
  scheduleKind: ScheduleFormKind;
  /** interval: 分钟数（十进制字符串）；daily: `HH:mm`。 */
  scheduleExpr: string;
  /** 仅 scheduleKind ≠ none 时有意义。 */
  enabled: boolean;
}
