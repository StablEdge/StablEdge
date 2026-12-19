import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import { listPlugins } from "../knowledge-plugins/api";
import { hideShortcutText } from "../../components/chrome/hideShortcut";
import {
  searchPlugins,
  searchSettings,
  searchSkills,
  type CapabilityHit,
} from "./capabilitySearch";

export interface CapabilitySearchResult {
  settings: CapabilityHit[];
  plugins: CapabilityHit[];
  skills: CapabilityHit[];
  /** 插件 / 技能清单还在读；设置是本地静态索引，不参与。 */
  loading: boolean;
}

async function loadSkills(): Promise<SkillInfo[]> {
  const local: SkillInfo[] = await invokeCmd(CMD.SKILL_DB_LIST);
  return TEAM_SKILLS.mergeSealedEnterpriseSkills(local);
}

/**
 * 设置 / 插件 / 技能三栏的数据：弹窗每次打开时各读一次本地清单，之后按输入在内存里过滤。
 * 只读本地库，不触发技能同步；任一来源失败只让那一栏为空，不拖垮整个搜索框。
 */
export function useCapabilitySearch(isOpen: boolean, query: string): CapabilitySearchResult {
  const { t: tSettings, i18n } = useTranslation("settings");
  const { t: tShell } = useTranslation("shell");
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [plugins, setPlugins] = useState<KnowledgePlugin[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    const skillsTask = loadSkills()
      .then((items) => {
        if (!cancelled) setSkills(items);
      })
      .catch((error: unknown) => logger.warn("[search] load skills failed:", error));
    const pluginsTask = listPlugins()
      .then((items) => {
        if (!cancelled) setPlugins(items);
      })
      .catch((error: unknown) => logger.warn("[search] load plugins failed:", error));
    void Promise.all([skillsTask, pluginsTask]).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const settings = useMemo(() => {
    // 分区标题里的 `{{shortcut}}`（隐藏快捷键）按平台填真实组合键，mac 上搜「⌃⌘H」也能命中。
    const shortcut = hideShortcutText(tShell);
    return searchSettings(query, (key) => tSettings(key, { shortcut }));
  }, [query, tSettings, tShell]);
  const pluginHits = useMemo(
    () => searchPlugins(query, plugins, i18n.language),
    [i18n.language, plugins, query],
  );
  const skillHits = useMemo(() => searchSkills(query, skills), [query, skills]);

  return { settings, plugins: pluginHits, skills: skillHits, loading };
}
