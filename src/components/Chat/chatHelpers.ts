import { invokeCmd } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { logger } from "../../platform/log";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import { skillSourceKey, type SkillSourceKey } from "../Skills/skillTypes";

export interface SkillBrief {
  name: string;
  description: string;
  enabled: boolean;
}

/** 技能清单里的一条（含已停用的）：只有名字、描述、启用状态与来源键，不带技能正文。 */
export interface SkillCatalogEntry extends SkillBrief {
  source: SkillSourceKey;
}

/**
 * 本地技能清单（含已停用的），失败时抛错：包裹停用态与悬停卡「来源」行要分清
 * 「停用了」与「没读到」。
 */
export async function loadSkillCatalog(): Promise<SkillCatalogEntry[]> {
  const rows = await invokeCmd(CMD.SKILL_DB_LIST);
  // sidecar 解析失败（`sync_error`）的行仍在表里保住 uuid，但本轮没被加载，不能让用户 `#` 到。
  const local = rows.filter((s) => !s.sync_error || s.sync_error.trim().length === 0);
  // sealed 企业安装不在 skill_registry，但 sidecar 已作 managed 条目挂载、可以 `#` 显式调用。
  const merged = await TEAM_SKILLS.mergeSealedEnterpriseSkills(local);
  return merged.map((s) => ({
    name: s.name,
    description: s.description,
    enabled: s.enabled,
    source: skillSourceKey(s),
  }));
}

/**
 * 拉本地已启用的 skill 清单（供 Chat 页提示词拼装）。
 *
 * 失败降级：`skill_db_list` 抛错（如本地 `user.db` 打开失败，对应
 * `SKILL_DB_OP_FAILED`）时**不阻断聊天主流程**——Chat 不带 skill 也能工作；
 * 但会通过受限 logger 记录错误，避免"空列表"吞掉真实
 * 故障（评审修正：Step 8 review）。把 skill 列表作为"软依赖"处理是产品决策，
 * 不是错误处理纪律的降级。
 */
export async function fetchSkillList(): Promise<SkillBrief[]> {
  try {
    const catalog = await loadSkillCatalog();
    return catalog
      .filter((s) => s.enabled)
      .map((s) => ({ name: s.name, description: s.description, enabled: s.enabled }));
  } catch (e) {
    logger.warn("[chatHelpers] fetchSkillList failed, fallback to []:", e);
    return [];
  }
}
