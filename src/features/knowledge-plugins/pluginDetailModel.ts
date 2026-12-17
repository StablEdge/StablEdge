import type { TFunction } from "i18next";
import { PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART } from "../../entities/knowledge-plugin/constants";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { formatPluginPermissionHint } from "../../entities/knowledge-plugin/permissionLabels";
import { SENSITIVE_RISK_KEY } from "./installPermissionRisk";
import { PLUGIN_LAUNCH_WINDOW_HINT_KEY } from "./PluginInstallLocations";
import { starterCardsLine } from "./starterCardsLine";

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 必需权限：安装记录里的权限去掉可选项，以及已被「启动方式」取代的自启项。 */
export function requiredPluginPermissions(plugin: KnowledgePlugin): string[] {
  const optional = new Set([
    ...plugin.optionalWorkspacePermissions,
    ...plugin.optionalHostPermissions,
    PLUGIN_PERMISSION_UI_WINDOW_AUTOSTART,
  ]);
  return Array.from(new Set(plugin.capabilities ?? [])).filter((code) => !optional.has(code));
}

/**
 * 权限行下的一句说明：敏感权限沿用安装审阅框的风险说明，其余用权限词汇表里的大白话说明；
 * 词汇表里没有的权限只显示名字。
 */
export function pluginPermissionHint(code: string, t: TFunction): string | undefined {
  const key = (SENSITIVE_RISK_KEY as Record<string, string>)[code];
  return key ? t(key) : formatPluginPermissionHint(code, t);
}

/**
 * 插件详情头部右侧的能力图标：把技能、工作区、知识源、示例卡、后台任务这些声明各转成一句话，
 * 悬停时显示、同时作 aria-label。顺序固定，空列表时整排不显示。
 */
export interface PluginAbilityLine {
  /** 稳定标识，同时用作 data-testid 的后缀。 */
  id: "skills" | "knowledge" | "workspace" | "launch-window" | "starter-cards" | "background";
  text: string;
}

export function pluginAbilityLines(plugin: KnowledgePlugin, t: Translate): PluginAbilityLine[] {
  const lines: PluginAbilityLine[] = [];
  if (plugin.hasSkills) lines.push({ id: "skills", text: t("plugins.detail.ability.skills") });
  if (plugin.hasKnowledgeProviders) {
    lines.push({ id: "knowledge", text: t("plugins.detail.ability.knowledge") });
  }
  if (plugin.hasWorkspaces) {
    lines.push(
      (plugin.launchWindowWorkspaceIds ?? []).length > 0
        ? { id: "launch-window", text: t(PLUGIN_LAUNCH_WINDOW_HINT_KEY) }
        : { id: "workspace", text: t("plugins.detail.ability.workspace") },
    );
  }
  if (plugin.starterCards) {
    lines.push({ id: "starter-cards", text: starterCardsLine(plugin.starterCards, t) });
  }
  if (plugin.hasBackgroundTasks) {
    lines.push({ id: "background", text: t("plugins.detail.ability.background") });
  }
  return lines;
}
