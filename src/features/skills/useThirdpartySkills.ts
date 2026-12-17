import { useCallback, useState } from "react";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { markAbilityInstalled } from "../../stores/abilityHighlightStore";
import type { ThirdpartyProviderStatus, ThirdpartySkillItem } from "../../generated/commands";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import type { AbilityDomain } from "./AbilityCenterNavigation";
import { thirdpartyForgeHint, type ThirdpartyForgeHint } from "./thirdpartyForgeHint";

/** skills.sh 第三方库：通道安装态、搜索与单个 skill 的安装卸载。 */
export function useThirdpartySkills({
  skills,
  loadSkills,
  emitSkillsChanged,
  deleteSkill,
  requestUninstall,
  onInstalled,
}: {
  skills: SkillInfo[];
  loadSkills: () => Promise<SkillInfo[]>;
  emitSkillsChanged: () => void;
  deleteSkill: (name: string) => Promise<void>;
  requestUninstall: (label: string, execute: () => Promise<void>) => void;
  onInstalled: (domain: AbilityDomain) => void;
}) {
  // 通道态：未安装通道时不允许搜索 / 安装单个 skill。
  const [provider, setProvider] = useState<ThirdpartyProviderStatus | null>(null);
  const [providerBusy, setProviderBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<ThirdpartySkillItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [uninstalling, setUninstalling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // 安装失败且需要去代码托管账号连接 / 重连时的提示（Q334）。
  const [forgeHint, setForgeHint] = useState<ThirdpartyForgeHint | null>(null);

  const loadProvider = useCallback(async () => {
    try {
      const status = await invokeCmd(CMD.SKILL_THIRDPARTY_PROVIDER_STATUS);
      setProvider(status);
    } catch (e) {
      logger.error("thirdparty provider status failed:", e);
    }
  }, []);

  const runSearch = useCallback(async (query: string) => {
    setSearching(true);
    setError(null);
    try {
      const result = await invokeCmd(CMD.SKILL_THIRDPARTY_SEARCH, {
        query: query.trim(),
        limit: 20,
      });
      setResults(result.items);
    } catch (e) {
      logger.error("thirdparty search failed:", e);
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setSearching(false);
    }
  }, []);

  const findInstalledName = (item: ThirdpartySkillItem): string | undefined => {
    const skillName = item.id || item.name;
    return skills.find(
      (s) =>
        s.source === "thirdparty" &&
        (s.name.toLowerCase() === item.name.toLowerCase() ||
          s.name.toLowerCase() === skillName.toLowerCase()),
    )?.name;
  };

  const uninstall = async (item: ThirdpartySkillItem) => {
    const name = findInstalledName(item);
    if (!name) return;
    setUninstalling(name);
    try {
      await deleteSkill(name);
    } finally {
      setUninstalling(null);
    }
  };

  const installProvider = async () => {
    if (providerBusy) return;
    setProviderBusy(true);
    setError(null);
    setDone(null);
    try {
      const status = await invokeCmd(CMD.SKILL_THIRDPARTY_PROVIDER_INSTALL, {
        scopeToken: requireAccountScopeToken(),
      });
      setProvider(status);
      await runSearch("");
    } catch (e) {
      logger.error("thirdparty provider install failed:", e);
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setProviderBusy(false);
    }
  };

  const uninstallProvider = async () => {
    if (providerBusy) return;
    setProviderBusy(true);
    setError(null);
    setDone(null);
    try {
      const status = await invokeCmd(CMD.SKILL_THIRDPARTY_PROVIDER_UNINSTALL, {
        scopeToken: requireAccountScopeToken(),
      });
      setProvider(status);
      setResults([]);
      await loadSkills();
      emitSkillsChanged();
    } catch (e) {
      logger.error("thirdparty provider uninstall failed:", e);
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setProviderBusy(false);
    }
  };

  const install = async (item: ThirdpartySkillItem) => {
    const skillName = item.id.trim() || item.name.trim();
    if (!skillName || installing) return;
    setInstalling(skillName);
    setError(null);
    setForgeHint(null);
    setDone(null);
    try {
      const row = await invokeCmd(CMD.SKILL_THIRDPARTY_INSTALL, {
        source: item.source,
        skillName,
        scopeToken: requireAccountScopeToken(),
      });
      await loadSkills();
      emitSkillsChanged();
      markAbilityInstalled("skill", row.name);
      setDone(row.custom_name?.trim() || row.name);
      onInstalled("skills");
    } catch (e) {
      logger.error("thirdparty install failed:", e);
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setForgeHint(thirdpartyForgeHint(e));
    } finally {
      setInstalling(null);
    }
  };

  return {
    provider,
    providerBusy,
    search,
    setSearch,
    results,
    searching,
    installing,
    uninstalling,
    error,
    forgeHint,
    done,
    installedNames: new Set(
      skills.filter((s) => s.source === "thirdparty").map((s) => s.name.toLowerCase()),
    ),
    loadProvider,
    runSearch,
    findInstalledName,
    install,
    requestUninstall: (item: ThirdpartySkillItem) =>
      requestUninstall(item.name, () => uninstall(item)),
    installProvider,
    uninstallProvider,
  };
}

export type ThirdpartySkills = ReturnType<typeof useThirdpartySkills>;
