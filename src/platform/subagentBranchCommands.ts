/**
 * 子代理分支工作流（5b）与按批次撤销的命令 args / result 契约。
 *
 * 与 `gitForgeCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface SubagentBranchCommandContracts {
  // ---- edit 域：按应用批次撤销（集成分支应用到工作区是一批） ----
  /** 本对话还能按批次撤销的写入批次（按时间先后）。 */
  edit_batches_list: { args: { threadId: P<"editBatchesList">[0] }; result: R<"editBatchesList"> };
  /** 撤销一批写入；`paths` 为空撤整批，文件退回这批写入之前。 */
  edit_batch_undo: {
    args: {
      threadId: P<"editBatchUndo">[0];
      batchId: P<"editBatchUndo">[1];
      paths: P<"editBatchUndo">[2];
      scopeToken: P<"editBatchUndo">[3];
    };
    result: R<"editBatchUndo">;
  };

  // ---- 子代理分支 ----
  /** 本对话的子代理任务分支与集成分支。 */
  subagent_branch_list: {
    args: { threadId: P<"subagentBranchList">[0] };
    result: R<"subagentBranchList">;
  };
  /** 分支相对起点的补丁（过长截断）。 */
  subagent_branch_diff: {
    args: { threadId: P<"subagentBranchDiff">[0]; name: P<"subagentBranchDiff">[1] };
    result: R<"subagentBranchDiff">;
  };
  /** 把任务分支合进集成分支；冲突返回 `conflict` 而非错误。 */
  subagent_branch_merge: {
    args: {
      threadId: P<"subagentBranchMerge">[0];
      name: P<"subagentBranchMerge">[1];
      strategy: P<"subagentBranchMerge">[2];
      scopeToken: P<"subagentBranchMerge">[3];
    };
    result: R<"subagentBranchMerge">;
  };
  /** 丢弃分支并归还槽位。 */
  subagent_branch_delete: {
    args: {
      threadId: P<"subagentBranchDelete">[0];
      name: P<"subagentBranchDelete">[1];
      scopeToken: P<"subagentBranchDelete">[2];
    };
    result: R<"subagentBranchDelete">;
  };
  /** 把集成分支应用到它所在仓库的工作区（一批写入，可按批次撤销）；多仓库时 `repoKey` 指定哪一条。 */
  subagent_integration_apply: {
    args: {
      threadId: P<"subagentIntegrationApply">[0];
      targetBranchOverride: P<"subagentIntegrationApply">[1];
      targetRoot: P<"subagentIntegrationApply">[2];
      repoKey: P<"subagentIntegrationApply">[3];
      scopeToken: P<"subagentIntegrationApply">[4];
    };
    result: R<"subagentIntegrationApply">;
  };

  // ---- 沙箱池（设置页） ----
  /** 沙箱目录的磁盘占用与槽位统计。 */
  subagent_sandbox_usage: { args: Record<string, never>; result: R<"subagentSandboxUsage"> };
  /** 清理空闲槽位的缓存（不动 busy / held 槽位）。 */
  subagent_sandbox_clear: {
    args: { scopeToken: P<"subagentSandboxClear">[0] };
    result: R<"subagentSandboxClear">;
  };
  /** 沙箱自动回收设置（闲置天数、单项目磁盘上限）。 */
  subagent_sandbox_policy_get: {
    args: Record<string, never>;
    result: R<"subagentSandboxPolicyGet">;
  };
  /** 保存回收设置并立即按新设置回收一次（只动空闲槽位）。 */
  subagent_sandbox_policy_set: {
    args: {
      policy: P<"subagentSandboxPolicySet">[0];
      scopeToken: P<"subagentSandboxPolicySet">[1];
    };
    result: R<"subagentSandboxPolicySet">;
  };
  /** 可回收的无主影子仓库（建沙箱失败遗留 / 项目已不存在），只统计不删。 */
  subagent_shadow_orphans_scan: {
    args: Record<string, never>;
    result: R<"subagentShadowOrphansScan">;
  };
  /** 清理无主影子仓库；宿主加锁后重新判定，不接受前端列表。 */
  subagent_shadow_orphans_clean: {
    args: { scopeToken: P<"subagentShadowOrphansClean">[0] };
    result: R<"subagentShadowOrphansClean">;
  };

  // ---- 调研报告 ----
  /** 把本对话某个子代理的报告复制到项目根 `docs/subagent-reports/<标题>.md`（同名追加序号）。 */
  subagent_report_save_to_project: {
    args: {
      threadId: P<"subagentReportSaveToProject">[0];
      workerId: P<"subagentReportSaveToProject">[1];
      title: P<"subagentReportSaveToProject">[2];
      scopeToken: P<"subagentReportSaveToProject">[3];
    };
    result: R<"subagentReportSaveToProject">;
  };
}
