import { useState } from "react";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { rescanSkills, uninstallSkill } from "../../platform/skillInstall";
import {
  type EnterpriseUninstallAction,
  type SkillInfo,
  skillDisplayName,
} from "../../components/Skills/skillTypes";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import type { SkillRegistrations } from "../../flavor/teamTables.types";

export type PublishedLevel = "department" | "company";

/**
 * 待确认的卸载动作：label 用于对话框展示，execute 是确认后才执行的删除。
 * `publishedLevel` 非空 = 该 Skill 已发布到部门 / 企业：对话框改为二选一
 * （仅本机移除 / 同时删除企业 Skill），execute 收到用户的选择。
 */
export interface PendingUninstall {
  label: string;
  publishedLevel?: PublishedLevel;
  execute: (enterpriseAction?: EnterpriseUninstallAction) => Promise<void>;
}

/** 已装载 Skill 在 UB 登记表里的发布级别；未发布返回 `undefined`。 */
export function skillPublishedLevel(
  registrations: SkillRegistrations,
  skill: SkillInfo,
): PublishedLevel | undefined {
  const registration = skill.uuid ? registrations.byClientUuid.get(skill.uuid) : undefined;
  return TEAM_SKILLS.isPublished(registration)
    ? (TEAM_SKILLS.registrationLevel(registration) as PublishedLevel)
    : undefined;
}

/** 卸载是不可逆删除，任何入口（本地/市场/三方）都必须先过危险确认对话框。 */
export function useSkillUninstall({
  skills,
  loadSkills,
  emitSkillsChanged,
  skillRegistrations,
}: {
  skills: SkillInfo[];
  loadSkills: () => Promise<SkillInfo[]>;
  emitSkillsChanged: () => void;
  skillRegistrations: SkillRegistrations;
}) {
  const [pendingUninstall, setPendingUninstall] = useState<PendingUninstall | null>(null);
  const [uninstallConfirming, setUninstallConfirming] = useState(false);

  const requestUninstall = (
    label: string,
    execute: (enterpriseAction?: EnterpriseUninstallAction) => Promise<void>,
    publishedLevel?: PublishedLevel,
  ) => setPendingUninstall({ label, publishedLevel, execute });

  const deleteSkill = async (name: string, enterpriseAction?: EnterpriseUninstallAction) => {
    const skill = skills.find((s) => s.name === name);
    try {
      if (skill?.source === "enterprise_managed") {
        // sealed 企业安装：本机没有文件，走企业安装记录卸载。
        const installationUuid = skill.enterprise_installation_uuid;
        if (installationUuid) {
          await invokeCmd(CMD.SKILL_ENTERPRISE_UNINSTALL, {
            installationUuid,
            scopeToken: requireAccountScopeToken(),
          });
          await loadSkills();
          emitSkillsChanged();
        }
      } else if (skill?.uid && skill.source === "marketplace") {
        await invokeCmd(CMD.SKILL_MARKETPLACE_UNINSTALL, {
          skillUid: skill.uid,
          scopeToken: requireAccountScopeToken(),
        });
        await rescanSkills();
      } else if (skill?.source === "thirdparty") {
        await invokeCmd(CMD.SKILL_THIRDPARTY_UNINSTALL, {
          name,
          scopeToken: requireAccountScopeToken(),
        });
        await rescanSkills();
      } else {
        await uninstallSkill({ name, enterprise_action: enterpriseAction ?? null });
        // 登记表变了（解除关联 / 删除企业 Skill），让徽标立刻刷新。
        if (enterpriseAction) void skillRegistrations.reload();
      }
    } catch (e) {
      logger.error(e);
    }
  };

  // 已装载卡片的卸载：已发布到企业的 Skill 不能在用户不知情时把企业里的记录一并删掉
  // （那会卸载所有成员），所以先查登记表决定走普通确认还是二选一。
  const requestLoadedUninstall = (skill: SkillInfo) => {
    requestUninstall(
      skillDisplayName(skill),
      (enterpriseAction) => deleteSkill(skill.name, enterpriseAction),
      skillPublishedLevel(skillRegistrations, skill),
    );
  };

  const confirmUninstall = async (enterpriseAction?: EnterpriseUninstallAction) => {
    if (!pendingUninstall) return;
    setUninstallConfirming(true);
    try {
      await pendingUninstall.execute(enterpriseAction);
    } finally {
      setUninstallConfirming(false);
      setPendingUninstall(null);
    }
  };

  return {
    pendingUninstall,
    uninstallConfirming,
    requestUninstall,
    requestLoadedUninstall,
    confirmUninstall,
    cancelUninstall: () => setPendingUninstall(null),
    deleteSkill,
  };
}
