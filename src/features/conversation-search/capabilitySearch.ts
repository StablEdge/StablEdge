import type { SkillInfo } from "../../components/Skills/skillTypes";
import { skillDisplayName } from "../../components/Skills/skillTypes";
import { pluginDescription, pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { isTeamOnlyHidden } from "../settings/edition";
import { searchSettingsEntries, settingsHitPath } from "../settings/settingsSearch";

export type CapabilityKind = "setting" | "plugin" | "skill";

/** 顶部搜索里设置 / 插件 / 技能三栏共用的结果行。 */
export interface CapabilityHit {
  kind: CapabilityKind;
  /** 列表内唯一键。 */
  key: string;
  /** 跳转目标：设置是二级页 id，插件是 pluginId，技能是 name。 */
  target: string;
  title: string;
  subtitle: string;
}

type Translate = (key: string) => string;

function normalize(query: string): string {
  return query.trim().toLowerCase();
}

function contains(value: string | undefined, needle: string): boolean {
  return Boolean(value && value.toLowerCase().includes(needle));
}

/** 标题命中排在只命中描述的前面：用户搜的通常是名字。 */
function rankByTitle(hits: CapabilityHit[], needle: string): CapabilityHit[] {
  if (!needle) return hits;
  const titled = hits.filter((hit) => contains(hit.title, needle));
  const rest = hits.filter((hit) => !contains(hit.title, needle));
  return [...titled, ...rest];
}

/**
 * 设置栏与设置页内搜索同源（`settings/settingsSearch.ts`，索引来自导航树）。空查询只列各分组；
 * 只命中分组名时给分组本身，不把下面的页全部带出来。跳转目标是二级页 id，副标题是「分组 › 页」。
 *
 * `translate` 需要能解析 `ns:key`（不带前缀的键在 settings 命名空间）。
 */
export function searchSettings(
  query: string,
  translate: Translate,
  hideTeamOnly: boolean = isTeamOnlyHidden(),
): CapabilityHit[] {
  return searchSettingsEntries(query, translate, hideTeamOnly).map((hit) => ({
    kind: "setting",
    key: hit.key,
    target: hit.page,
    title: hit.title,
    subtitle: hit.kind === "group" ? "" : settingsHitPath(hit),
  }));
}

export function searchSkills(query: string, skills: readonly SkillInfo[]): CapabilityHit[] {
  const needle = normalize(query);
  const hits = skills
    .filter(
      (skill) =>
        !needle ||
        contains(skill.name, needle) ||
        contains(skill.custom_name, needle) ||
        contains(skill.description, needle),
    )
    .map<CapabilityHit>((skill) => ({
      kind: "skill",
      key: skill.name,
      target: skill.name,
      title: skillDisplayName(skill),
      subtitle: skill.description,
    }));
  return rankByTitle(hits, needle);
}

export function searchPlugins(
  query: string,
  plugins: readonly KnowledgePlugin[],
  locale: string,
): CapabilityHit[] {
  const needle = normalize(query);
  const hits: CapabilityHit[] = [];
  for (const plugin of plugins) {
    const title = pluginDisplayName(plugin, locale);
    const subtitle = pluginDescription(plugin, locale);
    const matched =
      !needle ||
      contains(title, needle) ||
      contains(plugin.name, needle) ||
      contains(plugin.pluginId, needle) ||
      contains(subtitle, needle);
    if (!matched) continue;
    hits.push({ kind: "plugin", key: plugin.pluginId, target: plugin.pluginId, title, subtitle });
  }
  return rankByTitle(hits, needle);
}
