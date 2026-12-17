/**
 * 「这个文件夹已经是项目」：从 reconcile dry-run 认出已有项目、判断它是否已归档、恢复归档。
 *
 * 弹窗报错后跟「打开该项目」链接；已归档的项目点链接时先恢复再切过去（`workspace_open`
 * 不会自动恢复，见 0.4.7 接口-A数据层 §2.1）。项目名与归档状态读宿主在 `plan.target` 里给的值，
 * 不查项目清单：清单对未置顶项目只返回最近 10 个，老项目在里面找不到（接口-A项目重定位 §2.1）。
 */
import type { WorkspaceReconcilePlan, WorkspaceReconcileTarget } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import {
  EXISTING_PROJECT_ACTIONS,
  RECONCILE_MOVE_ACTION,
  RECONCILE_NAME_PLACEHOLDER,
  RECONCILE_NAME_SEPARATOR,
} from "./constants";

/** 目录已登记成的那个项目。 */
export interface ExistingProject {
  uuid: string;
  name: string;
  /** 已归档：点「打开该项目」时先恢复。 */
  archived: boolean;
}

/** 选的目录已经是项目：弹窗不关，在文件夹字段下报错并给出「打开该项目」。 */
export class ExistingProjectError extends Error {
  readonly project: ExistingProject;

  constructor(project: ExistingProject) {
    super(project.name);
    this.name = "ExistingProjectError";
    this.project = project;
  }
}

/** 新建时选到的目录是搬走的旧项目（action=move）：确认框「恢复之前的项目」要显示的信息。 */
export interface RelocatedProject {
  uuid: string;
  name: string;
  /** 库里记的原位置。 */
  oldPath: string;
  /** 原位置还在（复制而不是移动），确认框多提示一句。 */
  oldPathExists: boolean;
  threadCount: number;
  /** 已归档：确认时带 `restoreArchived`，同一事务里取消归档。 */
  archived: boolean;
}

/** `archivedAt` 有值即已归档（RFC3339 字符串，null 表示没归档）。 */
function isTargetArchived(target: WorkspaceReconcileTarget): boolean {
  return typeof target.archivedAt === "string";
}

/** 宿主没给 `target` 时的兜底：冲突取 `.sd` 标记认的那个项目，否则取第一个认领它的项目。 */
function existingUuidOf(plan: WorkspaceReconcilePlan): string {
  if (plan.action !== "conflict") return plan.proposedUuid;
  if (plan.markerUuid && plan.conflictUuids.includes(plan.markerUuid)) return plan.markerUuid;
  return plan.conflictUuids[0] ?? plan.proposedUuid;
}

/** dry-run 认出目录已是项目时返回那个项目，否则 null（可以照常登记 / 重绑定）。 */
export function existingProjectFromPlan(plan: WorkspaceReconcilePlan): ExistingProject | null {
  if (!EXISTING_PROJECT_ACTIONS.includes(plan.action)) return null;
  const { target } = plan;
  if (target) return { uuid: target.uuid, name: target.name, archived: isTargetArchived(target) };
  return {
    uuid: existingUuidOf(plan),
    name: plan.existingNames.join(RECONCILE_NAME_SEPARATOR) || RECONCILE_NAME_PLACEHOLDER,
    archived: false,
  };
}

/** dry-run 认出目录是搬走的旧项目时返回确认信息，否则 null（照旧走重绑定确认）。 */
export function relocatedProjectFromPlan(plan: WorkspaceReconcilePlan): RelocatedProject | null {
  const { target } = plan;
  if (plan.action !== RECONCILE_MOVE_ACTION || !target) return null;
  return {
    uuid: target.uuid,
    name: target.name,
    oldPath: target.path,
    oldPathExists: target.pathExists,
    threadCount: target.threadCount,
    archived: isTargetArchived(target),
  };
}

/** 恢复已归档项目（幂等），再刷新项目清单让侧栏立刻显示它。 */
export async function restoreArchivedProject(workspaceUuid: string): Promise<void> {
  await invokeCmd(CMD.WORKSPACE_SET_ARCHIVED, {
    uuid: workspaceUuid,
    archived: false,
    scopeToken: requireAccountScopeToken(),
  });
  await useWorkspaceStore.getState().load();
}
