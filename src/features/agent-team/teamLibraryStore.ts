/**
 * 团队页的角色库与团队定义，真相源是宿主 `team.db`（读写见 `teamLibraryPersistence`）。
 *
 * 人数上限、档位允许的工具等规则也从宿主取（`policy`）：前端只拿来提示和禁用按钮，
 * 能不能存以宿主校验为准。这里的角色只在团队里用，与对话页的两个子代理无关。
 */
import { create } from "zustand";
import type { TeamPolicy } from "../../generated/commands";
import { LIBRARY_STATUS, ROLE_CAPABILITY } from "./constants";
import { randomAppearance } from "./roleAppearance";
import type { LibraryStatus, RoleCapability, RoleImportMissing, Team, TeamRole } from "./types";

interface TeamLibraryState {
  status: LibraryStatus;
  policy: TeamPolicy | null;
  roles: TeamRole[];
  teams: Team[];
  /** 本次运行里导入的角色缺了哪些能力，按角色 id；在编辑器里保存或删掉角色后清除。 */
  importMissing: Record<string, RoleImportMissing>;
}

export const useTeamLibraryStore = create<TeamLibraryState>()(() => ({
  status: LIBRARY_STATUS.IDLE,
  policy: null,
  roles: [],
  teams: [],
  importMissing: {},
}));

/** 去掉某个角色的导入缺失标记；没有时原样返回。 */
export function withoutImportMissing(
  marks: Record<string, RoleImportMissing>,
  roleId: string,
): Record<string, RoleImportMissing> {
  if (!(roleId in marks)) return marks;
  const next = { ...marks };
  delete next[roleId];
  return next;
}

/** 某个能力档位允许的工具；策略还没读到时为空。 */
export function capabilityTools(policy: TeamPolicy | null, capability: RoleCapability): string[] {
  return policy?.capabilityTools.find((entry) => entry.capability === capability)?.tools ?? [];
}

/** 新角色的草稿：`id` 为空，存的时候由宿主分配。 */
export function emptyRole(policy: TeamPolicy | null): TeamRole {
  return {
    id: "",
    name: "",
    description: "",
    capability: ROLE_CAPABILITY.READONLY,
    model: null,
    tools: capabilityTools(policy, ROLE_CAPABILITY.READONLY),
    rolePrompt: "",
    appearance: randomAppearance(),
  };
}

export function teamsUsingRole(teams: Team[], roleId: string): Team[] {
  return teams.filter((team) => team.leadRoleId === roleId || team.memberRoleIds.includes(roleId));
}

export function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some((current) => current.id === item.id)
    ? items.map((current) => (current.id === item.id ? item : current))
    : [...items, item];
}
