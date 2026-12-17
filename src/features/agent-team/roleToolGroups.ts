import { ROLE_TOOL_GROUPS, ROLE_TOOL_OTHER_GROUP } from "./constants";

/** 按编辑器的分组排好可选工具；没归组的放进「其他」，空组不出现。 */
export function groupRoleTools(tools: string[]): { key: string; tools: string[] }[] {
  const grouped = new Set(ROLE_TOOL_GROUPS.flatMap((group) => group.tools));
  const loose = tools.filter((tool) => !grouped.has(tool));
  return ROLE_TOOL_GROUPS.map((group) => ({
    key: group.key,
    tools: [
      ...group.tools.filter((tool) => tools.includes(tool)),
      ...(group.key === ROLE_TOOL_OTHER_GROUP ? loose : []),
    ],
  })).filter((group) => group.tools.length > 0);
}
