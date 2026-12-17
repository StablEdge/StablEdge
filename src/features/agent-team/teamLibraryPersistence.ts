/**
 * 角色库与团队定义和宿主 `team.db` 之间的读写。
 *
 * 登录作用域就绪后 `hydrateTeamLibrary` 读一次（`rehydrateUserPersistedStores` 里调）；
 * 之后每次保存、删除都等宿主确认后才改本地状态，宿主拒绝时原样抛给界面显示原因。
 */
import type { TeamInput, TeamRoleInput } from "../../generated/commands";
import { captureAccountScopeToken, requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { LIBRARY_STATUS } from "./constants";
import { upsertById, useTeamLibraryStore, withoutImportMissing } from "./teamLibraryStore";
import {
  PRESET_BUDGET_TOKENS,
  PRESET_TEAMS,
  presetAppearance,
  presetRoles,
  type PresetRole,
  type PresetTeam,
} from "./teamPresets";
import type { Team, TeamRole } from "./types";

export function toRoleInput(role: TeamRole, isNew: boolean): TeamRoleInput {
  return {
    id: isNew ? null : role.id,
    name: role.name,
    description: role.description,
    capability: role.capability,
    model: role.model,
    tools: role.tools,
    rolePrompt: role.rolePrompt,
    appearance: role.appearance,
  };
}

export function toTeamInput(team: Team): TeamInput {
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    leadRoleId: team.leadRoleId,
    memberRoleIds: team.memberRoleIds,
    limits: team.limits,
    allowRecruit: team.allowRecruit,
  };
}

/**
 * 从宿主读规则、角色库与团队。读失败时标记失败，界面给出重试。
 * 新库第一次加载时先补上预设团队再标记就绪，新用户进来就能直接开办公室。
 */
export async function hydrateTeamLibrary(): Promise<void> {
  if (!captureAccountScopeToken()) return;
  useTeamLibraryStore.setState({ status: LIBRARY_STATUS.LOADING });
  try {
    useTeamLibraryStore.setState(await readTeamLibrary());
    await seedPresetTeamsOnce();
    useTeamLibraryStore.setState({ status: LIBRARY_STATUS.READY });
  } catch (error) {
    logger.warn("team library load failed:", error);
    useTeamLibraryStore.setState({ status: LIBRARY_STATUS.FAILED });
  }
}

async function readTeamLibrary() {
  const [policy, roles, teams] = await Promise.all([
    invokeCmd(CMD.TEAM_POLICY_GET),
    invokeCmd(CMD.TEAM_ROLE_LIST),
    invokeCmd(CMD.TEAM_LIST),
  ]);
  return { policy, roles, teams };
}

/**
 * 静默重读角色库与团队：不动 `status`（不闪加载态、开着的编辑框不被卸掉），不补预设。
 * 终端改了团队数据（`team_changed`）时用；读失败只记日志，留着旧列表。
 */
export async function refreshTeamLibrary(): Promise<void> {
  if (!captureAccountScopeToken()) return;
  try {
    useTeamLibraryStore.setState(await readTeamLibrary());
  } catch (error) {
    logger.warn("team library refresh failed:", error);
  }
}

/**
 * 宿主只在库第一次认领、且还没有任何角色与团队时放行，之后删光也不再补。
 * 补失败不挡角色库加载：已建好的角色留着，用户仍可在团队页手动添加预设。
 */
async function seedPresetTeamsOnce(): Promise<void> {
  try {
    const claimed = await invokeCmd(CMD.TEAM_PRESET_SEED_CLAIM, {
      scopeToken: requireAccountScopeToken(),
    });
    if (claimed) await addPresetTeams(PRESET_TEAMS);
  } catch (error) {
    logger.warn("team preset seed failed:", error);
  }
}

export async function saveTeamRole(role: TeamRole, isNew: boolean): Promise<TeamRole> {
  const saved = await invokeCmd(CMD.TEAM_ROLE_SAVE, {
    role: toRoleInput(role, isNew),
    scopeToken: requireAccountScopeToken(),
  });
  // 在编辑器里存过，算用户看过导入时缺的能力了，标记不再显示。
  useTeamLibraryStore.setState((state) => ({
    roles: upsertById(state.roles, saved),
    importMissing: isNew
      ? state.importMissing
      : withoutImportMissing(state.importMissing, saved.id),
  }));
  return saved;
}

/** 删角色；还有团队在用时不删，返回这些团队的名字。 */
export async function deleteTeamRole(roleId: string): Promise<string[]> {
  const outcome = await invokeCmd(CMD.TEAM_ROLE_DELETE, {
    id: roleId,
    scopeToken: requireAccountScopeToken(),
  });
  if (outcome.deleted) {
    useTeamLibraryStore.setState((state) => ({
      roles: state.roles.filter((role) => role.id !== roleId),
      importMissing: withoutImportMissing(state.importMissing, roleId),
    }));
  }
  return outcome.blockingTeams;
}

export async function saveTeamDefinition(team: TeamInput): Promise<Team> {
  const saved = await invokeCmd(CMD.TEAM_SAVE, { team, scopeToken: requireAccountScopeToken() });
  useTeamLibraryStore.setState((state) => ({ teams: upsertById(state.teams, saved) }));
  return saved;
}

/**
 * 把预设团队写进宿主：角色库里已有同名角色就复用，没有才新建，再建团队。
 * 中途失败时已建好的角色留着，重试会按名字复用它们。
 */
export async function addPresetTeams(presets: PresetTeam[]): Promise<void> {
  for (const preset of presets) {
    const roleIds = new Map<string, string>();
    for (const role of presetRoles(preset)) {
      const existing = useTeamLibraryStore.getState().roles.find((item) => item.name === role.name);
      const saved =
        existing ??
        (await saveTeamRole(
          {
            id: "",
            name: role.name,
            description: role.description,
            capability: role.capability,
            model: null,
            tools: role.tools,
            rolePrompt: role.rolePrompt,
            appearance: presetAppearance(role),
          },
          true,
        ));
      roleIds.set(role.key, saved.id);
    }
    const idOf = (role: PresetRole) => roleIds.get(role.key) ?? "";
    await saveTeamDefinition({
      id: null,
      name: preset.name,
      description: preset.description,
      leadRoleId: idOf(preset.lead),
      memberRoleIds: preset.members.map(idOf),
      limits: { budgetTokens: PRESET_BUDGET_TOKENS },
      allowRecruit: false,
    });
  }
}

export async function deleteTeamDefinition(teamId: string): Promise<void> {
  await invokeCmd(CMD.TEAM_DELETE, { id: teamId, scopeToken: requireAccountScopeToken() });
  useTeamLibraryStore.setState((state) => ({
    teams: state.teams.filter((team) => team.id !== teamId),
  }));
}
