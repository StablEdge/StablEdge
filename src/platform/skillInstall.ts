import { requireAccountScopeToken } from "./accountScope";
import { invokeCommand, type CommandError } from "./invoke";
import { CMD } from "./commands";
import type {
  SkillBundleMember as GeneratedSkillBundleMember,
  SkillBundleSummary as GeneratedSkillBundleSummary,
  SkillInstallBatchResult as GeneratedSkillInstallBatchResult,
  SkillInstallCommitRequest as GeneratedSkillInstallCommitRequest,
  SkillInstallCommitResult as GeneratedSkillInstallCommitResult,
  SkillInstallContext,
  SkillInstallPreviewRequest as GeneratedSkillInstallPreviewRequest,
  SkillInstallPreviewResult,
  SkillUninstallRequest,
  SkillUninstallResult,
} from "../generated/commands";

/** 统一安装协议适配边界；业务组件不得直接调用 invokeCommand。 */
export type SkillInstallPreviewRequest = GeneratedSkillInstallPreviewRequest;
export type SkillInstallPreview = SkillInstallPreviewResult;
export type SkillInstallCommitRequest = GeneratedSkillInstallCommitRequest;
export type SkillInstallCommitResult = GeneratedSkillInstallCommitResult;
export type SkillInstallRuntimeContext = SkillInstallContext;
export type SkillInstallBatchResult = GeneratedSkillInstallBatchResult;
export type SkillBundleSummary = GeneratedSkillBundleSummary;
export type SkillBundleMember = GeneratedSkillBundleMember;

/** 批量提交时可选的合集；缺省则只批量安装、不建合集。 */
export interface SkillBundleDraft {
  name: string;
}

export interface SkillInstallStructuredError {
  code: string;
  message: string;
  retryable: boolean;
}

export async function getSkillInstallContext(): Promise<SkillInstallContext> {
  return invokeCommand<SkillInstallContext>(CMD.SKILL_INSTALL_CONTEXT);
}

export async function previewSkillInstall(
  request: SkillInstallPreviewRequest,
): Promise<SkillInstallPreview> {
  return invokeCommand<SkillInstallPreview>(CMD.SKILL_INSTALL_PREVIEW, {
    request,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function commitSkillInstall(
  request: SkillInstallCommitRequest,
): Promise<SkillInstallCommitResult> {
  return invokeCommand<SkillInstallCommitResult>(CMD.SKILL_INSTALL_COMMIT, {
    request,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function uninstallSkill(
  request: SkillUninstallRequest,
): Promise<SkillUninstallResult> {
  return invokeCommand<SkillUninstallResult>(CMD.SKILL_INSTALL_UNINSTALL, {
    request,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 同一预览里的多个候选一次安装；全成或整体回滚（`SKILL_INSTALL_BATCH_ROLLED_BACK`）。 */
export async function commitSkillInstallMany(
  previewToken: string,
  candidateIds: string[],
  bundle?: SkillBundleDraft,
): Promise<SkillInstallBatchResult> {
  return invokeCommand<SkillInstallBatchResult>(CMD.SKILL_INSTALL_COMMIT_MANY, {
    request: { previewToken, candidateIds, bundle: bundle ?? null },
    scopeToken: requireAccountScopeToken(),
  });
}

export async function listSkillBundles(): Promise<SkillBundleSummary[]> {
  return invokeCommand<SkillBundleSummary[]>(CMD.SKILL_BUNDLE_LIST);
}

export async function setSkillBundleEnabled(
  bundleId: string,
  enabled: boolean,
): Promise<SkillBundleSummary> {
  return invokeCommand<SkillBundleSummary>(CMD.SKILL_BUNDLE_SET_ENABLED, {
    bundleId,
    enabled,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function uninstallSkillBundle(bundleId: string): Promise<void> {
  await invokeCommand<null>(CMD.SKILL_BUNDLE_UNINSTALL, {
    bundleId,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 把已装 Skill 并成新的手动合集；已在别的合集里的离开原合集（Q403）。 */
export async function createSkillBundle(
  name: string,
  skillUuids: string[],
): Promise<SkillBundleSummary> {
  return invokeCommand<SkillBundleSummary>(CMD.SKILL_BUNDLE_CREATE, {
    name,
    skillUuids,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function addSkillBundleMembers(
  bundleId: string,
  skillUuids: string[],
): Promise<SkillBundleSummary> {
  return invokeCommand<SkillBundleSummary>(CMD.SKILL_BUNDLE_ADD_MEMBERS, {
    bundleId,
    skillUuids,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function renameSkillBundle(
  bundleId: string,
  name: string,
): Promise<SkillBundleSummary> {
  return invokeCommand<SkillBundleSummary>(CMD.SKILL_BUNDLE_RENAME, {
    bundleId,
    name,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 移出成员（Skill 保留）；合集因此变空被删除时返回 `null`。 */
export async function removeSkillBundleMembers(
  bundleId: string,
  skillUuids: string[],
): Promise<SkillBundleSummary | null> {
  return invokeCommand<SkillBundleSummary | null>(CMD.SKILL_BUNDLE_REMOVE_MEMBERS, {
    bundleId,
    skillUuids,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 解散手动合集，成员 Skill 全部保留；返回原成员数。 */
export async function dissolveSkillBundle(bundleId: string): Promise<number> {
  return invokeCommand<number>(CMD.SKILL_BUNDLE_DISSOLVE, {
    bundleId,
    scopeToken: requireAccountScopeToken(),
  });
}

export async function rescanSkills(): Promise<number> {
  return invokeCommand<number>(CMD.SKILL_INSTALL_RESCAN, {
    scopeToken: requireAccountScopeToken(),
  });
}

export function toSkillInstallError(error: unknown): SkillInstallStructuredError {
  const commandError = error as Partial<CommandError>;
  if (
    typeof commandError.code === "string" &&
    typeof commandError.message === "string" &&
    typeof commandError.retryable === "boolean"
  ) {
    return {
      code: commandError.code,
      message: commandError.message,
      retryable: commandError.retryable,
    };
  }
  return {
    code: "SKILL_INSTALL_UNKNOWN",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}
