/**
 * 把校验过的导入文件写进角色库：先按宿主策略整体规划（重名改名、缺失能力、团队结构），
 * 规划不通过就一个都不写；规划通过后逐个交给宿主保存，角色 id 由宿主重新分配。
 *
 * - 重名：与角色库（或团队库）里已有的、或同一文件里先导入的重名时，改名为「名字 (2)」「名字 (3)」…；
 * - 缺失能力：本机没有或当前档位不允许的工具先去掉、本机模型目录里没有的模型改为跟随默认，
 *   都记进 `importMissing` 在界面上标出，不静默丢掉也不中断导入。
 */
import type { TeamPolicy } from "../../generated/commands";
import { BUDGET_UNLIMITED } from "./constants";
import { saveTeamDefinition, saveTeamRole } from "./teamLibraryPersistence";
import { capabilityTools, useTeamLibraryStore } from "./teamLibraryStore";
import {
  TeamTransferError,
  TRANSFER_ERROR_KEY,
  type TeamTransferFile,
  type TransferRole,
} from "./teamTransferFormat";
import type { RoleImportMissing, Team, TeamRole } from "./types";

export interface ImportContext {
  policy: TeamPolicy | null;
  roles: TeamRole[];
  teams: Team[];
  /** 本机模型目录里的模型 key；目录还没读到（为空）时不判断模型缺失。 */
  modelKeys: string[];
}

export interface PlannedRole {
  ref: string;
  originalName: string;
  role: TeamRole;
  missing: RoleImportMissing;
}

export interface PlannedTeam {
  originalName: string;
  name: string;
  description: string;
  leadRef: string;
  memberRefs: string[];
  budgetTokens: number;
  allowRecruit: boolean;
}

export interface ImportPlan {
  roles: PlannedRole[];
  team: PlannedTeam | null;
}

export interface ImportedRole {
  name: string;
  originalName: string;
  missing: RoleImportMissing;
}

export interface ImportOutcome {
  roles: ImportedRole[];
  team: { name: string; originalName: string } | null;
  /** 中途宿主拒绝时的原始错误；已写进去的角色留在角色库里。 */
  failure: unknown;
}

export function hasMissing(missing: RoleImportMissing): boolean {
  return missing.tools.length > 0 || missing.model !== null;
}

/** 已被占用时依次试「名字 (2)」「名字 (3)」…；按字符截短底名，保证不超过名称上限。 */
export function uniqueName(name: string, taken: ReadonlySet<string>, maxChars: number): string {
  if (!taken.has(name)) return name;
  for (let index = 2; ; index += 1) {
    const suffix = ` (${index})`;
    const base = Array.from(name)
      .slice(0, Math.max(1, maxChars - suffix.length))
      .join("")
      .trimEnd();
    const candidate = `${base}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function charCount(text: string): number {
  return Array.from(text).length;
}

function checkLength(text: string, max: number | undefined, field: string): void {
  if (max !== undefined && charCount(text) > max) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.FIELD, { field });
  }
}

function planRole(
  source: TransferRole,
  index: number,
  ctx: ImportContext,
  taken: Set<string>,
): PlannedRole {
  const policy = ctx.policy;
  const field = (key: string) => `roles[${index}].${key}`;
  const originalName = source.name.trim();
  checkLength(originalName, policy?.nameMaxChars, field("name"));
  checkLength(source.description.trim(), policy?.descriptionMaxChars, field("description"));
  checkLength(source.rolePrompt, policy?.rolePromptMaxChars, field("rolePrompt"));
  const name = uniqueName(originalName, taken, policy?.nameMaxChars ?? charCount(originalName) + 8);
  taken.add(name);
  const allowed = capabilityTools(policy, source.capability);
  const modelMissing =
    source.model !== null && ctx.modelKeys.length > 0 && !ctx.modelKeys.includes(source.model);
  return {
    ref: source.ref,
    originalName,
    role: {
      id: "",
      name,
      description: source.description.trim(),
      capability: source.capability,
      model: modelMissing ? null : source.model,
      tools: source.tools.filter((tool) => allowed.includes(tool)),
      rolePrompt: source.rolePrompt,
      appearance: source.appearance,
    },
    missing: {
      tools: source.tools.filter((tool) => !allowed.includes(tool)),
      model: modelMissing ? source.model : null,
    },
  };
}

function planTeam(file: TeamTransferFile, ctx: ImportContext): PlannedTeam | null {
  const team = file.team;
  if (!team) return null;
  const policy = ctx.policy;
  const originalName = team.name.trim();
  checkLength(originalName, policy?.nameMaxChars, "team.name");
  checkLength(team.description.trim(), policy?.descriptionMaxChars, "team.description");
  if (policy && team.memberRefs.length > policy.maxMembers) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.TEAM_TOO_LARGE);
  }
  if (policy && team.memberRefs.length < policy.minMembers) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.TEAM_TOO_SMALL);
  }
  const budget = team.limits.budgetTokens;
  if (
    policy &&
    budget !== BUDGET_UNLIMITED &&
    (budget < policy.budgetTokensMin || budget > policy.budgetTokensMax)
  ) {
    throw new TeamTransferError(TRANSFER_ERROR_KEY.BUDGET);
  }
  const taken = new Set(ctx.teams.map((item) => item.name));
  return {
    originalName,
    name: uniqueName(originalName, taken, policy?.nameMaxChars ?? charCount(originalName) + 8),
    description: team.description.trim(),
    leadRef: team.leadRef,
    memberRefs: team.memberRefs,
    budgetTokens: budget,
    allowRecruit: team.allowRecruit,
  };
}

/** 整体规划；有一处不合宿主策略就抛 `TeamTransferError`，什么都不写。 */
export function planTeamImport(file: TeamTransferFile, ctx: ImportContext): ImportPlan {
  const taken = new Set(ctx.roles.map((role) => role.name));
  const roles = file.roles.map((role, index) => planRole(role, index, ctx, taken));
  return { roles, team: planTeam(file, ctx) };
}

/** 按规划逐个保存；宿主中途拒绝时停下，把已写入的部分和原因一起交回界面。 */
export async function runTeamImport(plan: ImportPlan): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { roles: [], team: null, failure: null };
  const ids = new Map<string, string>();
  try {
    for (const item of plan.roles) {
      const saved = await saveTeamRole(item.role, true);
      ids.set(item.ref, saved.id);
      outcome.roles.push({
        name: saved.name,
        originalName: item.originalName,
        missing: item.missing,
      });
      if (hasMissing(item.missing)) {
        useTeamLibraryStore.setState((state) => ({
          importMissing: { ...state.importMissing, [saved.id]: item.missing },
        }));
      }
    }
    const team = plan.team;
    if (team) {
      const saved = await saveTeamDefinition({
        id: null,
        name: team.name,
        description: team.description,
        leadRoleId: ids.get(team.leadRef) ?? "",
        memberRoleIds: team.memberRefs.map((ref) => ids.get(ref) ?? ""),
        limits: { budgetTokens: team.budgetTokens },
        allowRecruit: team.allowRecruit,
      });
      outcome.team = { name: saved.name, originalName: team.originalName };
    }
  } catch (error) {
    outcome.failure = error;
  }
  return outcome;
}
