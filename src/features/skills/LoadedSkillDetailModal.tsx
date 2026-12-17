import type { ComponentProps } from "react";
import { SkillDetailModal } from "../../components/Skills/SkillDetailModal";
import { skillIsEnterpriseManaged } from "../../components/Skills/skillTypes";
import { TEAM_SKILL_UI } from "../../flavor/teamSkillUi";

export type LoadedSkillDetailModalProps = ComponentProps<typeof SkillDetailModal>;

/**
 * 已装载页点卡片 / 顶部搜索定位打开的详情：sealed 企业 Skill 本机没有目录，读文件树只会报
 * 「无法读取技能目录」，改开名片；其余照旧进 `SkillDetailModal`。
 */
export function LoadedSkillDetailModal({ skill, onClose, onSaved }: LoadedSkillDetailModalProps) {
  if (skillIsEnterpriseManaged(skill)) {
    return <TEAM_SKILL_UI.SealedSkillDetailModal skill={skill} onClose={onClose} />;
  }
  return <SkillDetailModal skill={skill} onClose={onClose} onSaved={onSaved} />;
}
