/**
 * 项目重定位（0.4.7）的宿主命令 args / result 契约。
 *
 * 与 `archiveCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface CommandContracts extends`
 * 合并；命令名常量 `CMD.WORKSPACE_RELOCATE_PREVIEW` 登记在 `commands.ts`。确认沿用
 * `workspace_reconcile_confirm`（请求带 `restoreArchived`）。语义见 `docs/data-lifecycle.md`「项目重定位」
 * 与 `docs/error-codes.md` §64。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;

export interface WorkspaceRelocateCommandContracts {
  /**
   * 把项目 `uuid` 对齐到目录 `path`，返回 `WorkspaceReconcilePlan`（`relocateUuid` 有值）。`.sd` 不符、
   * 目录已是别的项目、有对话在运行等情况报 `WORKSPACE_RELOCATE_*`。
   */
  workspace_relocate_preview: {
    args: {
      uuid: P<"workspaceRelocatePreview">[0];
      path: P<"workspaceRelocatePreview">[1];
      scopeToken: P<"workspaceRelocatePreview">[2];
    };
    result: GeneratedCommandResult<G["workspaceRelocatePreview"]>;
  };
}
