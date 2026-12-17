/**
 * 任务双向同步（41-4）命令的 args / result 契约，经 `CommandContracts extends
 * IssueSyncCommandContracts` 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 签名引用宿主 codegen 生成的 `CommandSignatures`（`issueSync*`）。凭据只经
 * `issue_sync_credentials_save` 交给宿主写入 Keyring，任何返回值都不含凭据。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface IssueSyncCommandContracts {
  /** 各平台的可用性、已存凭据字段名、绑定与出站状态。 */
  issue_sync_platforms: { result: R<"issueSyncPlatforms"> };
  issue_sync_credentials_save: {
    args: {
      platform: P<"issueSyncCredentialsSave">[0];
      fields: P<"issueSyncCredentialsSave">[1];
      scopeToken: P<"issueSyncCredentialsSave">[2];
    };
    result: R<"issueSyncCredentialsSave">;
  };
  issue_sync_disconnect: {
    args: { platform: P<"issueSyncDisconnect">[0]; scopeToken: P<"issueSyncDisconnect">[1] };
    result: R<"issueSyncDisconnect">;
  };
  /** 校验连接：只回是否成功与缺的权限。 */
  issue_sync_verify: {
    args: {
      platform: P<"issueSyncVerify">[0];
      target: P<"issueSyncVerify">[1];
      options: P<"issueSyncVerify">[2];
      scopeToken: P<"issueSyncVerify">[3];
    };
    result: R<"issueSyncVerify">;
  };
  /** `options` 只认飞书项目的 `plugin_token_type`；宿主允许省略（按空处理）。 */
  issue_sync_targets: {
    args: {
      platform: P<"issueSyncTargets">[0];
      options: P<"issueSyncTargets">[1];
      scopeToken: P<"issueSyncTargets">[2];
    };
    result: R<"issueSyncTargets">;
  };
  /** 飞书项目：空间下未禁用的工作项类型。 */
  issue_sync_work_item_types: {
    args: {
      platform: P<"issueSyncWorkItemTypes">[0];
      target: P<"issueSyncWorkItemTypes">[1];
      options: P<"issueSyncWorkItemTypes">[2];
      scopeToken: P<"issueSyncWorkItemTypes">[3];
    };
    result: R<"issueSyncWorkItemTypes">;
  };
  /** 保存绑定，`input.baseRevision` 对不上返回 `ISSUE_SYNC_CONFLICT`。 */
  issue_sync_binding_save: {
    args: { input: P<"issueSyncBindingSave">[0]; scopeToken: P<"issueSyncBindingSave">[1] };
    result: R<"issueSyncBindingSave">;
  };
  issue_sync_retry: {
    args: { platform: P<"issueSyncRetry">[0]; scopeToken: P<"issueSyncRetry">[1] };
    result: R<"issueSyncRetry">;
  };
  /** 收件箱：未处理的同步冲突提示。 */
  issue_sync_conflicts: { result: R<"issueSyncConflicts"> };
  issue_sync_conflict_dismiss: {
    args: { id: P<"issueSyncConflictDismiss">[0]; scopeToken: P<"issueSyncConflictDismiss">[1] };
    result: R<"issueSyncConflictDismiss">;
  };
  /** Q307：任务的「同步到」与已有远端对象（去掉平台后仍列出，界面提示远端保留）。 */
  issue_sync_route_get: {
    args: { issueId: P<"issueSyncRouteGet">[0] };
    result: R<"issueSyncRouteGet">;
  };
  /** Q307：改「同步到」，`routes` 0 条为内置、1 条为已启用平台 + 当前绑定目标。 */
  issue_sync_route_set: {
    args: {
      issueId: P<"issueSyncRouteSet">[0];
      routes: P<"issueSyncRouteSet">[1];
      scopeToken: P<"issueSyncRouteSet">[2];
    };
    result: R<"issueSyncRouteSet">;
  };
  /** Q315：外部任务的执行封顶（`cap` 为 `no_exec` / `local_edit`；非外部任务为空）。 */
  issue_exec_cap_get: {
    args: { issueId: P<"issueExecCapGet">[0] };
    result: R<"issueExecCapGet">;
  };
  /** Q315：本人确认后放开外部任务的执行封顶到 `local_edit`。 */
  issue_exec_cap_release: {
    args: { issueId: P<"issueExecCapRelease">[0]; scopeToken: P<"issueExecCapRelease">[1] };
    result: R<"issueExecCapRelease">;
  };
  /** 设为不允许，封顶回到 `no_exec`；已经不允许的原样返回。下一次放行判定起生效。 */
  issue_exec_cap_revoke: {
    args: { issueId: P<"issueExecCapRevoke">[0]; scopeToken: P<"issueExecCapRevoke">[1] };
    result: R<"issueExecCapRevoke">;
  };
  /** 清除手动值、跟随默认（`manual` 变为 null）；本来没有手动值的原样返回。 */
  issue_exec_cap_clear: {
    args: { issueId: P<"issueExecCapClear">[0]; scopeToken: P<"issueExecCapClear">[1] };
    result: R<"issueExecCapClear">;
  };
}
