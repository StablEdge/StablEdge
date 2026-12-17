import type { TeamPolicy } from "../../generated/commands";
import { LIBRARY_STATUS, ROLE_CAPABILITY } from "./constants";
import { ROLE_PRESETS } from "./roleAppearance";
import { useTeamLibraryStore } from "./teamLibraryStore";
import type { Team, TeamRole } from "./types";

const READONLY_TOOLS = ["text_file", "web_search"];

/** 测试用的宿主策略：与宿主默认一致，含负责人 12 人。 */
export const TEST_POLICY: TeamPolicy = {
  maxPeople: 12,
  maxMembers: 11,
  minMembers: 1,
  nameMaxChars: 40,
  descriptionMaxChars: 200,
  rolePromptMaxChars: 8000,
  budgetTokensMin: 1000,
  budgetTokensMax: 100_000_000,
  capabilityTools: [
    { capability: ROLE_CAPABILITY.READONLY, tools: READONLY_TOOLS },
    { capability: ROLE_CAPABILITY.OPERABLE, tools: [...READONLY_TOOLS, "terminal"] },
  ],
};

export function testRole(id: string, name: string): TeamRole {
  return {
    id,
    name,
    description: "",
    capability: ROLE_CAPABILITY.READONLY,
    model: null,
    tools: READONLY_TOOLS,
    rolePrompt: "",
    appearance: ROLE_PRESETS.calm,
  };
}

export function testTeam(id: string, leadRoleId: string, memberRoleIds: string[]): Team {
  return {
    id,
    name: `团队${id}`,
    description: "",
    leadRoleId,
    memberRoleIds,
    limits: { budgetTokens: 200_000 },
    allowRecruit: false,
  };
}

export function seedLibrary(roles: TeamRole[], teams: Team[]): void {
  useTeamLibraryStore.setState({ status: LIBRARY_STATUS.READY, policy: TEST_POLICY, roles, teams });
}
