import type { ReactNode } from "react";
import { CheckCircle2, Puzzle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { CliLoadedSection } from "../abilities/cli/CliLoadedSection";
import { isLocalAbilityDomain } from "../abilities/localAbilityDomain";
import { McpLoadedSection } from "../abilities/mcp/McpLoadedSection";
import { PowerPackLoadedSection } from "../abilities/power-pack/PowerPackLoadedSection";
import { AbilityCatalogLoading } from "./AbilityCatalogPrimitives";
import type { AbilityDomain } from "./AbilityCenterNavigation";
import { ABILITY_DOMAIN_PLUGINS, hostHasAbilityDomain } from "./abilityDomains";
import { ABILITY_LOADED_HEADING_ICON_SIZE, AbilityLoadedHeading } from "./AbilityLoadedHeading";

/**
 * 「全部」里自带数据源的能力域区块，按顺序排在技能之后、插件之前（与筛选顶栏顺序一致）。
 * 各区块自己取数、自己挂弹窗，没有可展示的内容时不渲染区块；新增区块加在这里即可。
 * 例外：能力合集在筛选顶栏里排最前，「全部」里排在 CLI 之后、插件之前（11-23 定）。
 */
const ALL_VIEW_SELF_SOURCED_SECTIONS = [
  { key: "mcp", Section: McpLoadedSection },
  { key: "cli", Section: CliLoadedSection },
  { key: "packs", Section: PowerPackLoadedSection },
] as const;

function SelfSourcedSections() {
  return (
    <>
      {ALL_VIEW_SELF_SOURCED_SECTIONS.map(({ key, Section }) => (
        <Section key={key} />
      ))}
    </>
  );
}

/**
 * 能力页「已装载」分段的内容编排（首屏）。
 *
 * 只负责按能力域挑选要展示的区块；技能网格、插件区、MCP 管理区都由调用方传入，
 * 技能网格即 `LoadedSkillsWithBundles`（合集堆叠卡片 + 散装 Skill），「全部」与「技能」共用同一份，
 * 所以「全部」里的技能段自带合集区块（契约 §3 #15）；`#` 选择器另走 Skill 列表，仍列单个 Skill。
 * 避免本组件反向依赖 `AbilityCenter` 的数据与回调。「全部」里自带数据源的区块（MCP、CLI 与各自页签
 * 同一张完整卡片、列出全部；另有能力合集，见 `ALL_VIEW_SELF_SOURCED_SECTIONS`）不依赖调用方，由本组件直接挂载。
 * 不开放插件的系统上插件区不挂（`abilityDomains.ts`）。
 */
export function AbilityLoadedSection({
  filter,
  loading,
  hasSkills,
  skillsGrid,
  pluginSection,
  mcpSection,
}: {
  filter: AbilityDomain;
  loading: boolean;
  hasSkills: boolean;
  skillsGrid: ReactNode;
  pluginSection: ReactNode;
  mcpSection: ReactNode;
}) {
  const { t } = useTranslation("skills");

  const showPlugins = hostHasAbilityDomain(ABILITY_DOMAIN_PLUGINS);

  if (isLocalAbilityDomain(filter)) return <>{mcpSection}</>;
  if (filter === ABILITY_DOMAIN_PLUGINS) return showPlugins ? <>{pluginSection}</> : null;

  if (filter === "all") {
    const skillsLoading = loading && !hasSkills;
    const showSkills = skillsLoading || hasSkills;
    // 技能与插件各自加载：技能还在读时只占技能这一段的骨架，插件段照常自己出。
    return (
      <div className="space-y-8">
        {showSkills && (
          <section className="space-y-4">
            <AbilityLoadedHeading
              icon={<Puzzle size={ABILITY_LOADED_HEADING_ICON_SIZE} />}
              label={t("ability.tab.skills")}
            />
            {skillsLoading ? <AbilityCatalogLoading /> : skillsGrid}
          </section>
        )}
        <SelfSourcedSections />
        {showPlugins && pluginSection}
      </div>
    );
  }

  if (loading && !hasSkills) return <AbilityCatalogLoading />;
  if (!hasSkills) {
    return (
      <div className="flex flex-col items-center justify-center space-y-2 py-20 text-fg-subtle">
        <CheckCircle2 size={48} strokeWidth={1.5} />
        <p className="text-body">{t("ability.loaded.empty.title")}</p>
        <p className="text-caption">{t("ability.loaded.empty.hint")}</p>
      </div>
    );
  }
  return <>{skillsGrid}</>;
}
