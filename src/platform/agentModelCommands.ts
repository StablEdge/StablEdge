/**
 * Agent 模型指派与兜底模型链的命令 args / result 契约（方案 C 支8 兜底链挪到宿主）。
 *
 * 与 `uiThemeCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 * 类型全部取自生成的命令签名，不手抄。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface AgentModelCommandContracts {
  agent_model_assignments_get: {
    result: R<"agentModelAssignmentsGet">;
  };
  agent_model_assignments_update: {
    args: {
      assignments: P<"agentModelAssignmentsUpdate">[0];
      scopeToken: P<"agentModelAssignmentsUpdate">[1];
    };
    result: R<"agentModelAssignmentsUpdate">;
  };
  /** 宿主还没存过兜底链时为 `null`（待从前端持久化迁移一次）。 */
  agent_fallback_models_get: {
    result: R<"agentFallbackModelsGet">;
  };
  agent_fallback_models_set: {
    args: {
      models: P<"agentFallbackModelsSet">[0];
      scopeToken: P<"agentFallbackModelsSet">[1];
    };
    result: R<"agentFallbackModelsSet">;
  };
}
