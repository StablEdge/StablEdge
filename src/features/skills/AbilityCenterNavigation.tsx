import { Loader2, Plus, RefreshCw } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  PageFilterChips,
  PageHeader,
  PageIconButton,
  PagePrimaryButton,
  PageToolbarDivider,
} from "../../shared/ui/PageHeader";
import {
  PAGE_HEADER_ICON_SIZE,
  PAGE_HEADER_SMALL_ICON_SIZE,
} from "../../shared/ui/pageHeaderStyles";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { type AbilityDomain, hostHasAbilityDomain } from "./abilityDomains";

/** 顶级分段：已装载（首屏）/ 能力中心（公共发现）/ 企业（企业范围能力）。 */
export type AbilitySection = "loaded" | "center" | "enterprise";
// 能力域类型放在 `abilityDomains.ts`（它不能反过来依赖本组件，否则成环）；原有引用处照旧从这里取。
export type { AbilityDomain };
export type SkillTab = "all" | "marketplace" | "thirdparty";

const ALL_SECTION_LABEL_KEYS = [
  ["loaded", "ability.tab.loaded"],
  ["center", "ability.title"],
  ["enterprise", "ability.tab.enterprise"],
] as const satisfies readonly (readonly [AbilitySection, string])[];

/** 「企业」分段与「市场」来源都在 UB 上：没有 UB 服务的形态（StablEdge Me）不显示。 */
const SECTION_LABEL_KEYS = ALL_SECTION_LABEL_KEYS.filter(
  ([id]) => BUILD_CAPS.UB_SERVICES || id !== "enterprise",
);

const DOMAIN_LABEL_KEYS = [
  ["all", "ability.tab.all"],
  ["packs", "powerPack.tab"],
  ["skills", "ability.tab.skills"],
  ["mcp", "ability.tab.mcp"],
  ["cli", "cli.tab"],
  ["plugins", "ability.tab.plugins"],
] as const satisfies readonly (readonly [AbilityDomain, string])[];

const ALL_SKILL_SOURCE_LABEL_KEYS = [
  ["all", "tab.all"],
  ["marketplace", "tab.marketplace"],
  ["thirdparty", "tab.thirdparty"],
] as const satisfies readonly (readonly [SkillTab, string])[];

const SKILL_SOURCE_LABEL_KEYS = ALL_SKILL_SOURCE_LABEL_KEYS.filter(
  ([id]) => BUILD_CAPS.UB_SERVICES || id !== "marketplace",
);

/**
 * 能力页顶部：子页切「已装载 / 能力中心 / 企业」，能力域与技能来源降为第二行的筛选。
 *
 * `domain` 由调用方按当前分段喂入（已装载喂 `loadedFilter`，能力中心喂
 * `centerTab`），本组件不持有分段状态，只负责呈现与回调。本系统没有的能力域
 * （`abilityDomains.ts`）不出筛选项。
 */
export function AbilityCenterNavigation({
  section,
  domain,
  skillTab,
  syncing,
  onSectionChange,
  onDomainChange,
  onSkillTabChange,
  onSync,
  onToggleInstall,
  installLabel,
  installBusy = false,
}: {
  section: AbilitySection;
  domain: AbilityDomain;
  skillTab: SkillTab;
  syncing: boolean;
  onSectionChange: (section: AbilitySection) => void;
  onDomainChange: (domain: AbilityDomain) => void;
  onSkillTabChange: (tab: SkillTab) => void;
  onSync: () => void;
  onToggleInstall: () => void;
  installLabel?: string;
  /** 「全部」域按文件判定链路时要读包，期间转圈并禁用重复点击。 */
  installBusy?: boolean;
}) {
  const { t } = useTranslation(["skills", "shell", "usage-intro"]);
  const showDomains = section !== "enterprise";
  const domainKeys = DOMAIN_LABEL_KEYS.filter(([id]) => hostHasAbilityDomain(id));
  const showSources = section === "center" && domain === "skills";
  const canSync = domain === "all" || domain === "skills";
  // MCP 还没有安装链路；「全部」域此前也没有按钮，于是首屏（已装载 → 全部）
  // 压根找不到安装入口，用户得先猜到要切到技能或插件页去。CLI 页自带「扫描 / 添加」。
  // 功力包页自带「新建 / 导入」，不显示安装按钮。
  const canInstall =
    section !== "enterprise" && domain !== "mcp" && domain !== "cli" && domain !== "packs";

  return (
    <PageHeader
      title={t("nav.skills", { ns: "shell" })}
      description={t("steps.skills.body", { ns: "usage-intro" })}
      tabs={{
        items: SECTION_LABEL_KEYS.map(([id, key]) => ({ id, label: t(key) })),
        value: section,
        onChange: onSectionChange,
      }}
      actions={
        canSync || canInstall ? (
          <>
            {canSync && (
              <PageIconButton label={t("action.syncTitle")} onClick={onSync} disabled={syncing}>
                <RefreshCw size={PAGE_HEADER_ICON_SIZE} className={syncing ? "animate-spin" : ""} />
              </PageIconButton>
            )}
            {canInstall && (
              <PagePrimaryButton onClick={onToggleInstall} disabled={installBusy}>
                {installBusy ? (
                  <Loader2 size={PAGE_HEADER_SMALL_ICON_SIZE} className="animate-spin" />
                ) : (
                  <Plus size={PAGE_HEADER_SMALL_ICON_SIZE} />
                )}
                {installLabel ?? t("action.install")}
              </PagePrimaryButton>
            )}
          </>
        ) : undefined
      }
      toolbar={
        showDomains ? (
          <>
            <PageFilterChips
              items={domainKeys.map(([id, key]) => ({ id, label: t(key) }))}
              value={domain}
              onChange={onDomainChange}
            />
            {showSources && (
              <>
                <PageToolbarDivider />
                <PageFilterChips
                  items={SKILL_SOURCE_LABEL_KEYS.map(([id, key]) => ({ id, label: t(key) }))}
                  value={skillTab}
                  onChange={onSkillTabChange}
                />
              </>
            )}
          </>
        ) : undefined
      }
    />
  );
}
