/**
 * 团队版专有模块表·企业 Skill 界面：StablEdge Me 的空实现（Me 没有企业上下文：
 * 没有发布面板、企业 Skill 区和企业登记表）。
 * me 档构建时 vite.config.ts 把 `flavor/teamSkillUi` 指到这里，导出开源树时替换 `teamSkillUi.ts`。
 */
import type { SkillRegistrations, TeamSkillUi } from "./teamTables.types";

const Nothing = () => null;
const resolved = async () => null;

const NO_REGISTRATIONS: SkillRegistrations = {
  enabled: false,
  items: [],
  byClientUuid: new Map(),
  orphaned: [],
  failure: null,
  reload: async () => undefined,
  syncNow: resolved,
  publish: () => Promise.reject(new Error("enterprise skills are not available")),
  deleteEnterprise: resolved,
  detach: resolved,
};

export const TEAM_SKILL_UI: TeamSkillUi = {
  useEnterpriseSkillSync: () => undefined,
  useSkillRegistrations: () => NO_REGISTRATIONS,
  SkillPublishPanel: Nothing,
  EnterpriseSkillSection: Nothing,
  SealedSkillDetailModal: Nothing,
  OrphanedRegistrationsNotice: Nothing,
};
