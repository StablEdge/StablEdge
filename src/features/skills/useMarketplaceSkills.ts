import { useCallback, useState } from "react";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { rescanSkills } from "../../platform/skillInstall";
import { markAbilityInstalled } from "../../stores/abilityHighlightStore";
import type { MarketplaceResult, SkillInfo } from "../../components/Skills/skillTypes";
import type { AbilityDomain, AbilitySection } from "./AbilityCenterNavigation";
import { BUILD_CAPS } from "../../platform/buildFlavor";

/** Skill 市场：浏览 / 搜索、安装与卸载。 */
export function useMarketplaceSkills({
  skills,
  section,
  loadSkills,
  deleteSkill,
  requestUninstall,
  onInstalled,
}: {
  skills: SkillInfo[];
  section: AbilitySection;
  loadSkills: () => Promise<SkillInfo[]>;
  deleteSkill: (name: string) => Promise<void>;
  requestUninstall: (label: string, execute: () => Promise<void>) => void;
  onInstalled: (domain: AbilityDomain) => void;
}) {
  const [marketplace, setMarketplace] = useState<MarketplaceResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [installing, setInstalling] = useState<string | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);

  const load = useCallback(
    async (page = 1, q?: string, scopeType?: string) => {
      // Skill 市场在 UB 上：StablEdge Me 没有（本地与第三方源保留）。
      if (!BUILD_CAPS.UB_SERVICES) return;
      setLoading(true);
      try {
        const searchQ = q !== undefined ? q : search;
        // 契约 `SkillMarketplaceItem.tags` 标为 `unknown`（后端透传 JSON
        // passthrough，严格表达 wire shape 不确定性）；本地 `MarketplaceItem.tags`
        // 约定为 `string[]`。此处 `as unknown as MarketplaceResult` 的窄化
        // 是 UI 层对"后端约定"的信任声明，不是 `any` 泛滥；tags 的严格类型
        // 收敛归 P7-6 "SkillRow / 同步产物结构收敛"切片。
        const result = (await invokeCmd(CMD.SKILL_MARKETPLACE_BROWSE, {
          params: {
            page,
            size: 50,
            q: searchQ || null,
            category: null,
            scope_type: scopeType || null,
          },
        })) as unknown as MarketplaceResult;
        setMarketplace(result);
      } catch (e) {
        logger.error("marketplace load failed:", e);
      } finally {
        setLoading(false);
      }
    },
    [search],
  );

  const install = async (uid: string) => {
    setInstalling(uid);
    try {
      await invokeCmd(CMD.SKILL_MARKETPLACE_INSTALL, {
        skillUid: uid,
        scopeToken: requireAccountScopeToken(),
      });
      await rescanSkills();
      const installed = (await loadSkills()).find((skill) => skill.uid === uid);
      if (installed) markAbilityInstalled("skill", installed.name);
      await load(1, undefined, section === "enterprise" ? "enterprise" : undefined);
      onInstalled("skills");
    } catch (e) {
      logger.error("marketplace install failed:", e);
    } finally {
      setInstalling(null);
    }
  };

  const uninstall = async (uid: string) => {
    const skill = skills.find((s) => s.uid === uid);
    if (!skill) return;
    setUninstalling(uid);
    try {
      await deleteSkill(skill.name);
      await load();
    } finally {
      setUninstalling(null);
    }
  };

  const requestMarketplaceUninstall = (uid: string) => {
    const skill = skills.find((s) => s.uid === uid);
    requestUninstall(skill?.name ?? uid, () => uninstall(uid));
  };

  return {
    marketplace,
    loading,
    search,
    setSearch,
    installing,
    uninstalling,
    installedUids: new Set(skills.filter((s) => s.uid).map((s) => s.uid!)),
    load,
    install,
    requestUninstall: requestMarketplaceUninstall,
  };
}

export type MarketplaceSkills = ReturnType<typeof useMarketplaceSkills>;
