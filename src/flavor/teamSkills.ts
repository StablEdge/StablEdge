/**
 * 团队版专有模块表·企业 Skill 的流事件与提示：StablEdge Me 的空实现（Me 没有企业 Skill，
 * 流里不会有目录版本提示和 `skill_skipped`，输入框上方也就没有这条提示；已装载列表只有本机 Skill）。
 * me 档构建时 vite.config.ts 把 `flavor/teamSkills` 指到这里，导出开源树时替换 `teamSkills.ts`。
 */
import type { SkippedSkillNotice, TeamSkills } from "./teamTables.types";

const NO_SKIPS: readonly SkippedSkillNotice[] = [];
const noop = () => undefined;

export const TEAM_SKILLS: TeamSkills = {
  noteCatalogRevisionHint: () => false,
  settleLegacySkillWithdrawn: () => undefined,
  reportSkillSkipped: noop,
  useSkippedSkills: () => NO_SKIPS,
  dismissSkippedSkills: noop,
  resetSkippedSkills: noop,
  SKIPPED_TEXT_KEY: { NAMED: "", GENERIC: "" },
  mergeSealedEnterpriseSkills: async (local) => [...local],
  isPublished: () => false,
  registrationLevel: () => "private",
};
