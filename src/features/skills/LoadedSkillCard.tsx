import type { SyntheticEvent } from "react";
import { Puzzle, Trash2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { ACTION_BTN_CLASS, SkillCatalogCard } from "../../components/Skills/SkillCatalogCard";
import { CATALOG_CLAMP_TEXT_CLASS } from "../../components/Skills/catalogCardStyles";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  skillCanUninstall,
  skillDisabledPluginId,
  skillIsEnterpriseManaged,
  skillBadgeKey,
  skillIsUnavailable,
} from "../../components/Skills/skillTypes";
import { MoreMenu, type MoreMenuItem } from "../../shared/ui/MoreMenu";
import { Switch } from "../../shared/ui/Switch";
import { requestAbilityFocus } from "../../stores/abilityFocusRequestStore";
import { SkillIcon } from "./SkillIcon";
import {
  skillPresentedDescription,
  skillPresentedName,
  type SkillPresentation,
} from "./skillPresentation";
import { useSkillPresentationFor } from "./skillPresentationsContext";

/** 来源徽标配色（与页面既有 soft/文本色系一致）。 */
const SOURCE_BADGE_CLASS: Record<string, string> = {
  builtin: "bg-info-soft text-info",
  marketplace: "bg-success-soft text-success",
  thirdparty: "bg-brand-soft text-brand",
  upload: "bg-accent-soft text-accent",
  enterprise_managed: "bg-brand-soft text-brand",
  plugin: "bg-brand-soft text-brand",
  cli: "bg-info-soft text-info",
  mcp: "bg-info-soft text-info",
  agent: "bg-surface-card-control text-fg-secondary",
};

/** 「不可用」角标：解析失败等是 danger；所属插件未启用只是待用户处理，用 warning。 */
const UNAVAILABLE_BADGE_BASE_CLASS = "rounded-full px-2 py-0.5 text-micro font-medium";
const UNAVAILABLE_BADGE_ERROR_TONE = "bg-danger-soft text-danger";
const UNAVAILABLE_BADGE_PLUGIN_OFF_TONE = "bg-warning-soft text-warning";

const ACTION_ICON_SIZE = 14;
const MENU_ID_UNINSTALL = "uninstall";

/** 开关不阻止冒泡、⋯ 的菜单经 portal 仍沿组件树冒泡：外层拦一层，免得点了顺带打开详情。 */
const stop = (event: SyntheticEvent) => event.stopPropagation();

function SourceBadge({ skill }: { skill: Pick<SkillInfo, "source" | "is_builtin" | "carrier"> }) {
  const { t } = useTranslation("skills");
  const sourceKey = skillBadgeKey(skill);
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-micro font-medium ${SOURCE_BADGE_CLASS[sourceKey]}`}
    >
      {t(`source.${sourceKey}`)}
    </span>
  );
}

/** 已装载 skill 卡片。 */
export function LoadedSkillCard({
  skill,
  domainLabel,
  highlighted,
  publishedLevel,
  presentation: presentationProp,
  selected,
  onToggle,
  onDelete,
  onOpen,
}: {
  skill: SkillInfo;
  /**
   * `agents/stabledge.yaml` 等解析出的展示名 / 简介 / 图标；缺失时回退 name / description。
   * 不传时取 `LoadedSkillGrid` 下发的同名条目。
   */
  presentation?: SkillPresentation;
  /** 卡片左下角展示的能力归属标签。 */
  domainLabel?: string;
  /** 本次安装刚落地的技能。 */
  highlighted?: boolean;
  /** 已发布到企业的级别（`department | company`）；未登记 / private 时不传。 */
  publishedLevel?: "department" | "company";
  /** 多选选中。 */
  selected?: boolean;
  onToggle: (name: string, enabled: boolean) => void | Promise<void>;
  onDelete: (name: string) => void | Promise<void>;
  onOpen?: () => void;
}) {
  const { t } = useTranslation("skills");
  const presentationFromGrid = useSkillPresentationFor(skill.name);
  const presentation = presentationProp ?? presentationFromGrid;
  const displayName = skillPresentedName(skill, presentation);
  const description = skillPresentedDescription(skill, presentation);
  // 标题不是原 name（自定义名或声明的显示名）时，副标题保留原 name 便于辨认。
  const hasCustomName = displayName !== skill.name;
  // sealed 企业安装：本机无正文无目录，只能看名片 / 卸载；启用状态归企业安装记录。
  const managed = skillIsEnterpriseManaged(skill);
  // 目录在但 sidecar 解析失败：保留卡片（uuid 不丢），标"不可用"并给出原因。
  const unavailable = skillIsUnavailable(skill);
  // 插件携带的 Skill 因所属插件未启用而不可用：不是解析失败，引导去启用插件。
  const disabledPluginId = skillDisabledPluginId(skill);
  const showSwitch = !managed && !disabledPluginId;
  // 内置、插件携带的 Skill 不能单独卸载：⋯ 里一项都没有，整个 ⋯ 不渲染。
  const menuItems: MoreMenuItem[] = skillCanUninstall(skill)
    ? [
        {
          id: MENU_ID_UNINSTALL,
          label: t("action.uninstall"),
          icon: <Trash2 size={ACTION_ICON_SIZE} />,
          danger: true,
          onSelect: () => void onDelete(skill.name),
        },
      ]
    : [];

  return (
    <SkillCatalogCard
      highlighted={highlighted}
      selected={selected}
      title={displayName}
      leading={<SkillIcon presentation={presentation} />}
      subtitle={hasCustomName ? skill.name : skill.version ? `v${skill.version}` : undefined}
      badge={
        <div className="flex items-center gap-1.5">
          {unavailable && (
            <span
              className={`${UNAVAILABLE_BADGE_BASE_CLASS} ${disabledPluginId ? UNAVAILABLE_BADGE_PLUGIN_OFF_TONE : UNAVAILABLE_BADGE_ERROR_TONE}`}
              title={disabledPluginId ? t("status.pluginDisabled") : skill.sync_error}
              data-testid="skill-unavailable-badge"
            >
              {t("status.unavailable")}
            </span>
          )}
          {!skill.enabled && !unavailable && (
            <span className="rounded-full bg-surface-card-control px-2 py-0.5 text-micro font-medium text-fg-subtle">
              {t("status.disabled")}
            </span>
          )}
          {managed && (
            <span
              className="rounded-full bg-brand-soft px-2 py-0.5 text-micro font-medium text-brand"
              data-testid="skill-sealed-badge"
            >
              {t("enterprise.badge.sealed")}
            </span>
          )}
          {publishedLevel && (
            <span
              className="rounded-full bg-success-soft px-2 py-0.5 text-micro font-medium text-success"
              data-testid="skill-published-badge"
            >
              {t(`publish.badge.${publishedLevel}`)}
            </span>
          )}
          <SourceBadge skill={skill} />
        </div>
      }
      meta={
        <div className="space-y-1">
          <p
            className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted${skill.enabled ? "" : " opacity-60"}`}
          >
            {description || t("noDescription")}
          </p>
          {/* 插件未启用时原因在角标悬停里、底部有「去启用插件」，不再多占一行红字。 */}
          {unavailable && !disabledPluginId && (
            <p
              className={`${CATALOG_CLAMP_TEXT_CLASS} text-micro text-danger`}
              title={skill.sync_error}
            >
              {t("status.unavailableHint", { reason: skill.sync_error })}
            </p>
          )}
        </div>
      }
      footer={
        <>
          <div className="mr-auto flex items-center gap-2 self-center">
            {domainLabel && (
              <span className="rounded-md bg-surface-card-control px-2 py-0.5 text-caption font-medium text-fg-muted">
                {domainLabel}
              </span>
            )}
            {skill.use_count > 0 && (
              <span className="text-caption text-fg-subtle">
                {t("useCount", { count: skill.use_count })}
              </span>
            )}
          </div>
          {disabledPluginId && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                // 复用顶部搜索的跨页定位：落到「已装载 › 插件」并高亮该插件。
                requestAbilityFocus("plugin", disabledPluginId);
              }}
              className={ACTION_BTN_CLASS}
              data-testid="skill-enable-plugin"
            >
              <Puzzle size={ACTION_ICON_SIZE} />
              {t("action.enablePlugin")}
            </button>
          )}
          {(showSwitch || menuItems.length > 0) && (
            <span className="flex items-center gap-1" onClick={stop} onKeyDown={stop}>
              {showSwitch && (
                <Switch
                  checked={skill.enabled}
                  onChange={(next) => void onToggle(skill.name, next)}
                  ariaLabel={t("cli.card.toggle", { name: displayName })}
                  size="sm"
                />
              )}
              {menuItems.length > 0 && (
                <MoreMenu label={t("cli.card.more", { name: displayName })} items={menuItems} />
              )}
            </span>
          )}
        </>
      }
      onClick={onOpen}
    />
  );
}
