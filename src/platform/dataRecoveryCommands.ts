/**
 * 数据找回（0.4.0 P0-2：只读扫描 + 合并进当前账号）宿主命令的 args / result 契约。
 *
 * 从 `commands.ts` 拆出，经 `interface CommandContracts extends` 合并；命令名常量登记在
 * `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type Inspect = G["dataRecoverySessionInspect"];
type Approve = G["dataRecoverySessionApprove"];
type Apply = G["dataRecoverySessionApply"];

export interface DataRecoveryCommandContracts {
  data_recovery_scan: { result: GeneratedCommandResult<G["dataRecoveryScan"]> };
  data_recovery_session_inspect: {
    args: {
      sourceRoot: Parameters<Inspect>[0];
      options: Parameters<Inspect>[1];
      scopeToken: Parameters<Inspect>[2];
    };
    result: GeneratedCommandResult<Inspect>;
  };
  data_recovery_session_approve: {
    args: {
      sessionId: Parameters<Approve>[0];
      expectedPlanHash: Parameters<Approve>[1];
      scopeToken: Parameters<Approve>[2];
    };
    result: GeneratedCommandResult<Approve>;
  };
  data_recovery_session_apply: {
    args: {
      sessionId: Parameters<Apply>[0];
      expectedPlanHash: Parameters<Apply>[1];
      scopeToken: Parameters<Apply>[2];
    };
    result: GeneratedCommandResult<Apply>;
  };
}
