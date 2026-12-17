import type { SkillInfo } from "../../components/Skills/skillTypes";
import { sidecarFetch, type SidecarGet } from "../../platform/sidecar";

/**
 * 技能展示元数据（sidecar 解析 `agents/stabledge.yaml` → `openai.yaml` → frontmatter）。
 * 只影响列表 / 卡片的名字、简介与图标；拿不到时一切照旧显示 `name` / `description`。
 */
export const SKILL_PRESENTATION_PATH = "/api/v1/skills/presentation";
const LOCALE_QUERY_KEY = "locale";
/** 图标只接受 sidecar 已校验、净化后内联的 data URI，防止任何外链或脚本 URL 混进 `<img src>`。 */
const SAFE_ICON_PREFIXES = ["data:image/svg+xml;base64,", "data:image/png;base64,"] as const;

export type SkillPresentation = SidecarGet<typeof SKILL_PRESENTATION_PATH>[number];
export type SkillPresentationMap = ReadonlyMap<string, SkillPresentation>;

export function skillPresentationUrl(locale: string): string {
  const query = new URLSearchParams({ [LOCALE_QUERY_KEY]: locale });
  return `${SKILL_PRESENTATION_PATH}?${query.toString()}`;
}

export async function fetchSkillPresentations(locale: string): Promise<SkillPresentationMap> {
  const items = await sidecarFetch<SidecarGet<typeof SKILL_PRESENTATION_PATH>>(
    skillPresentationUrl(locale),
  );
  return new Map((items ?? []).map((item) => [item.name, item]));
}

function safeIcon(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return SAFE_ICON_PREFIXES.some((prefix) => value.startsWith(prefix)) ? value : undefined;
}

/** 暗色主题优先 `icon_dark`，缺失时回退 `icon`；都没有返回 undefined（调用方用默认图标）。 */
export function skillPresentationIcon(
  presentation: SkillPresentation | undefined,
  isDark: boolean,
): string | undefined {
  if (!presentation) return undefined;
  const dark = isDark ? safeIcon(presentation.icon_dark) : undefined;
  return dark ?? safeIcon(presentation.icon);
}

/**
 * 卡片标题：用户自定义名 > 展示元数据的显示名 > 原 `name`。
 * 自定义名是用户明确的选择，必须压过技能作者声明的显示名。
 */
export function skillPresentedName(
  skill: Pick<SkillInfo, "name" | "custom_name">,
  presentation: SkillPresentation | undefined,
): string {
  const custom = skill.custom_name?.trim();
  if (custom) return custom;
  const declared = presentation?.display_name.trim();
  return declared ? declared : skill.name;
}

/** 卡片简介：展示元数据的简介 > SKILL.md `description`。 */
export function skillPresentedDescription(
  skill: Pick<SkillInfo, "description">,
  presentation: SkillPresentation | undefined,
): string {
  const declared = presentation?.short_description.trim();
  return declared ? declared : skill.description;
}

/** 列表刷新键：只有技能集合或内容变了才重新拉展示元数据，启停 / 计数变化不触发。 */
export function skillPresentationKey(
  skills: readonly Pick<SkillInfo, "name" | "dir_hash">[],
): string {
  return skills.map((skill) => `${skill.name}:${skill.dir_hash ?? ""}`).join("|");
}
