/**
 * 项目目录对账（新建项目认出旧目录）与重定位（0.4.7，找不到的项目对齐到新目录）的宿主调用。
 *
 * 两个入口都返回 `WorkspaceReconcilePlan`，确认都走 `workspace_reconcile_confirm`；从
 * `workspaceStore` 拆出控制体积，store 只转调。契约见 `.scratch-review/0.4.7-archive-mw/接口-A项目重定位.md`、
 * `docs/data-lifecycle.md`「项目重定位」。本文件不得 import `workspaceStore`（避免循环依赖）。
 */
import type { WorkspaceReconcileApplyResult, WorkspaceReconcilePlan } from "../generated/commands";
import { captureAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";

/** 预览时抓下的账号作用域令牌随计划一起交回确认，换过账号的计划会被宿主拒绝。 */
export interface ScopedWorkspaceReconcilePlan {
  plan: WorkspaceReconcilePlan;
  scopeToken: AccountScopeToken;
}

export interface ConfirmReconcileOptions {
  /** 目标项目已归档时在同一事务里恢复（新建入口用；侧栏重定位一律不传）。 */
  restoreArchived?: boolean;
}

/** 确认成功后要刷新的 store 动作。 */
export interface ReconcileRefreshHooks {
  load: () => Promise<void>;
  loadIntegrityReport: () => Promise<void>;
  bumpFileTree: () => void;
}

function requireReconcileScopeToken(): AccountScopeToken {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) throw new Error("SCOPE_STALE");
  return scopeToken;
}

/** 新建项目入口：按目录里的 `.sd` 与已登记路径出计划。 */
export async function previewReconcilePlan(
  path: string,
  name: string,
): Promise<ScopedWorkspaceReconcilePlan> {
  const scopeToken = requireReconcileScopeToken();
  const plan = await invokeCmd(CMD.WORKSPACE_RECONCILE_PREVIEW, {
    path,
    name: name || null,
    scopeToken,
  });
  return { plan, scopeToken };
}

/** 重定位入口：把项目 `uuid` 对齐到 `path`；`.sd` 不符等情况由宿主报 §64 错误码。 */
export async function previewRelocatePlan(
  uuid: string,
  path: string,
): Promise<ScopedWorkspaceReconcilePlan> {
  const scopeToken = requireReconcileScopeToken();
  const plan = await invokeCmd(CMD.WORKSPACE_RELOCATE_PREVIEW, { uuid, path, scopeToken });
  return { plan, scopeToken };
}

/** 确认计划（两个入口共用），成功后刷新项目清单、完整性报告和文件树。 */
export async function confirmReconcilePlan(
  hooks: ReconcileRefreshHooks,
  scopedPlan: ScopedWorkspaceReconcilePlan,
  confirmed: boolean,
  options: ConfirmReconcileOptions = {},
): Promise<WorkspaceReconcileApplyResult> {
  const { plan, scopeToken } = scopedPlan;
  const result = await invokeCmd(CMD.WORKSPACE_RECONCILE_CONFIRM, {
    request: { plan, confirmed, restoreArchived: options.restoreArchived ?? false },
    scopeToken,
  });
  await hooks.load();
  await hooks.loadIntegrityReport();
  hooks.bumpFileTree();
  return result;
}
