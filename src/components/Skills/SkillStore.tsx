import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { invokeCmd, isErrorCode } from "../../platform/invoke";
import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { EVENT } from "../../platform/events";
import { emitUiEvent } from "../../platform/emit";
import { listenUiEvent } from "../../platform/listen";
import { scopedListen } from "../../platform/scopedListen";
import { logger } from "../../platform/log";
import { sidecarFetch, SidecarNotReadyError, type SidecarPut } from "../../platform/sidecar";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useAuthStore } from "../../stores/authStore";
import { WifiOff } from "../../shared/ui/icons";
import { LocalAbilitySection } from "../../features/abilities/LocalAbilitySection";
import { isLocalAbilityDomain } from "../../features/abilities/localAbilityDomain";
import { useMcpFocusRequestStore } from "../../features/abilities/mcp/mcpFocusRequestStore";
import { PluginManagerSection } from "../../features/knowledge-plugins/PluginManagerSection";
import { SkillInstallPanel, useSkillRegistryRefresh } from "../../features/skill-install";
import type { SkillInfo } from "./skillTypes";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import { TEAM_SKILL_UI } from "../../flavor/teamSkillUi";
import { LoadedSkillsWithBundles } from "../../features/skills/LoadedSkillsWithBundles";
import { LoadedSkillDetailModal } from "../../features/skills/LoadedSkillDetailModal";
import {
  AbilityCenterNavigation,
  type AbilityDomain,
  type AbilitySection,
  type SkillTab,
} from "../../features/skills/AbilityCenterNavigation";
import { AbilityLoadedSection } from "../../features/skills/AbilityLoadedSection";
import { AbilityOverviewSection } from "../../features/skills/AbilityOverviewSection";
import { AbilitySkillCatalog } from "../../features/skills/AbilitySkillCatalog";
import { SkillUninstallDialogs } from "../../features/skills/SkillUninstallDialogs";
import { useAbilityFocusRequest } from "../../features/skills/useAbilityFocusRequest";
import { PAGE_BODY_PADDING_CLASS } from "../../shared/ui/pageHeaderStyles";
import { useAbilityInstallRouting } from "../../features/skills/useAbilityInstallRouting";
import { useMarketplaceSkills } from "../../features/skills/useMarketplaceSkills";
import { useSkillUninstall } from "../../features/skills/useSkillUninstall";
import { useThirdpartySkills } from "../../features/skills/useThirdpartySkills";

export function AbilityCenter() {
  const { t } = useTranslation("skills");
  const { t: tKb } = useTranslation("kb");
  const authScopeRevision = useAuthStore((state) => state.scopeRevision);
  // 阶段 D：本机非内置 Skill 在 UB 的登记表（只读本地），已装载卡片据此打"已发布"徽标。
  const skillRegistrations = TEAM_SKILL_UI.useSkillRegistrations();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [offline, setOffline] = useState(false);

  const [showLocalInstall, setShowLocalInstall] = useState(false);
  const [pluginInstallRequestKey, setPluginInstallRequestKey] = useState(0);

  // 已装载是首屏：进入能力页先看自己装了什么，再去能力中心（未来商城）找新的。
  const [section, setSection] = useState<AbilitySection>("loaded");
  const [centerTab, setCenterTab] = useState<AbilityDomain>("all");
  const [skillTab, setSkillTab] = useState<SkillTab>("all");
  const [loadedFilter, setLoadedFilter] = useState<AbilityDomain>("all");
  const [allSearch, setAllSearch] = useState("");

  const [detailSkill, setDetailSkill] = useState<SkillInfo | null>(null);

  const loadSkills = useCallback(async (): Promise<SkillInfo[]> => {
    try {
      const data: SkillInfo[] = await invokeCmd(CMD.SKILL_DB_LIST);
      // sealed 企业安装没有本地文件、不进 skill_registry，但用户确实"装了"它：
      // 合并进已装载列表，否则装完看不见也不知道能不能用。
      const merged = await TEAM_SKILLS.mergeSealedEnterpriseSkills(data);
      setSkills(merged);
      return merged;
    } catch (e) {
      logger.error("load skills from DB failed:", e);
      return [];
    }
  }, []);

  const handleSync = useCallback(async () => {
    setLoading(true);
    try {
      const result = await invokeCmd(CMD.SKILL_SYNC_NOW);
      setOffline(result.offline);
      await loadSkills();
    } catch (e) {
      if (isErrorCode(e, ERROR_CODE.SKILL_SYNC_OP_FAILED)) {
        logger.error("[AbilityCenter] skill_sync_now 硬失败（非离线）:", e);
        setOffline(false);
      } else {
        logger.error("[AbilityCenter] skill_sync_now 宿主异常，兜底离线态:", e);
        setOffline(true);
      }
      await loadSkills();
    } finally {
      setLoading(false);
    }
  }, [loadSkills]);

  // 先读本地库马上出卡片，联网同步随后在后台跑（只让刷新按钮转圈）：
  // 本机已装好的东西不该跟着网络一起等。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await loadSkills();
      if (cancelled) return;
      setSkillsLoaded(true);
      await handleSync();
    })();
    return () => {
      cancelled = true;
    };
  }, [handleSync, loadSkills]);

  // 技能使用计数 / 自定义名 / 安装变更时（`SKILLS_CHANGED`）刷新已安装列表读数。
  // 仅本地读 `SKILL_DB_LIST`，不触发 sync，避免与 emit 端形成回环。
  useEffect(
    () =>
      scopedListen(
        () => listenUiEvent(EVENT.UI.SKILLS_CHANGED, () => void loadSkills()),
        "skill_store.skills_changed",
      ),
    [loadSkills],
  );

  useSkillRegistryRefresh(loadSkills);

  const emitSkillsChanged = () => {
    // 改走统一前端事件入口（`platform/emit.ts`），取消原先的动态
    // `import("@tauri-apps/api/event")` 直引——与 `chatStore.ts` `done/error`
    // 分支同入口，契约由 `EVENT.UI.SKILLS_CHANGED` 约束。
    emitUiEvent(EVENT.UI.SKILLS_CHANGED, {}).catch(() => {});
  };

  /**
   * 安装成功后统一落到「已装载」对应能力域：安装的东西去哪了必须一眼可见，
   * 否则用户只能自己猜是否装上了。
   */
  const goToInstalled = (installedDomain: AbilityDomain) => {
    setSection("loaded");
    setLoadedFilter(installedDomain);
    // 本地安装面板只在技能域有意义，跳到别的域时收起，避免下次回来突然冒出来。
    if (installedDomain !== "skills") setShowLocalInstall(false);
  };

  const uninstall = useSkillUninstall({
    skills,
    loadSkills,
    emitSkillsChanged,
    skillRegistrations,
  });
  const mp = useMarketplaceSkills({
    skills,
    section,
    loadSkills,
    deleteSkill: uninstall.deleteSkill,
    requestUninstall: uninstall.requestUninstall,
    onInstalled: goToInstalled,
  });
  const tp = useThirdpartySkills({
    skills,
    loadSkills,
    emitSkillsChanged,
    deleteSkill: uninstall.deleteSkill,
    requestUninstall: uninstall.requestUninstall,
    onInstalled: goToInstalled,
  });
  const loadMarketplace = mp.load;
  const { loadProvider: loadThirdpartyProvider, runSearch: searchThirdparty } = tp;

  // 企业当前只有 Skill 市场数据；MCP / 插件待后端具备企业 scope 后再开放二级域。
  const domain = section === "loaded" ? loadedFilter : section === "center" ? centerTab : "skills";
  const inCenter = section === "center";
  const overviewMode = inCenter && centerTab === "all";
  const mixedMode = inCenter && centerTab === "skills" && skillTab === "all";
  const showMarketplace =
    overviewMode ||
    (inCenter && centerTab === "skills" && (skillTab === "marketplace" || skillTab === "all"));
  const showThirdparty =
    overviewMode ||
    (inCenter && centerTab === "skills" && (skillTab === "thirdparty" || skillTab === "all"));

  useEffect(() => {
    if (showMarketplace && !mixedMode) {
      loadMarketplace(1);
    }
  }, [showMarketplace, loadMarketplace, mixedMode]);

  const runAllSearch = useCallback(
    async (query: string) => {
      await loadMarketplace(1, query);
      if (tp.provider?.installed) {
        await searchThirdparty(query);
      }
    },
    [loadMarketplace, tp.provider?.installed, searchThirdparty],
  );

  useEffect(() => {
    if (showThirdparty) {
      loadThirdpartyProvider();
    }
  }, [showThirdparty, loadThirdpartyProvider]);

  useEffect(() => {
    if (mixedMode) {
      void runAllSearch(allSearch);
    }
  }, [mixedMode, tp.provider?.installed, runAllSearch]);

  useEffect(() => {
    if (showThirdparty && tp.provider?.installed && !mixedMode) {
      searchThirdparty("");
    }
  }, [showThirdparty, tp.provider?.installed, searchThirdparty, mixedMode]);

  const install = useAbilityInstallRouting({ setSection, setLoadedFilter, setShowLocalInstall });
  const focusAbility = useCallback((target: AbilityDomain, skill: SkillInfo | null) => {
    setSection("loaded");
    setLoadedFilter(target);
    if (skill) setDetailSkill(skill);
  }, []);
  useAbilityFocusRequest({ skills, skillsLoaded, onFocus: focusAbility });
  // 对话工具卡「去设置」：落到已装载 › MCP，请求留给 McpSection 取走后打开详情。
  const mcpFocusSeq = useMcpFocusRequestStore((s) => s.request?.seq ?? 0);
  useEffect(() => {
    if (mcpFocusSeq) focusAbility("mcp", null);
  }, [focusAbility, mcpFocusSeq]);

  /**
   * sidecar 侧的 toggle 对"sidecar 未就绪"保持静默降级——
   * 只更新本地 DB，不把"sidecar 暂时不在"升级成 UI 级错误；其它错误仍
   * 在 `handleToggle` 里抛出交给受限 logger。
   */
  const trySidecarSideEffect = async (op: () => Promise<unknown>): Promise<void> => {
    try {
      await op();
    } catch (e) {
      if (e instanceof SidecarNotReadyError) return;
      throw e;
    }
  };

  const handleToggle = async (name: string, enabled: boolean) => {
    try {
      await trySidecarSideEffect(() =>
        sidecarFetch<SidecarPut<"/api/v1/skills/{name}/toggle">>(
          `/api/v1/skills/${encodeURIComponent(name)}/toggle?enabled=${enabled}`,
          { method: "PUT" },
        ),
      );
      await invokeCmd(CMD.SKILL_DB_TOGGLE, { name, enabled });
      setSkills((prev) => prev.map((s) => (s.name === name ? { ...s, enabled } : s)));
      emitSkillsChanged();
    } catch (e) {
      logger.error(e);
    }
  };

  // 「已装载」页展示所有已安装技能（启用 + 禁用）；禁用只切换状态、卡片保留，
  // 不再因 `enabled` 过滤而从列表消失（此前会被误认为“删除”）。
  const loadedSkills = skills;

  // 本地 MCP / CLI / 功力包只有「已装载」一种形态（没有商城），两个分段共用，按 domain 分发。
  const mcpSection = <LocalAbilitySection domain={domain} />;

  // 两个分段都要能从顶部「安装插件」触发安装，所以 installRequestKey 一并下发。
  const renderPluginSection = (mode: "installed" | "catalog") => (
    <PluginManagerSection
      mode={mode}
      installRequestKey={pluginInstallRequestKey}
      pendingPackage={mode === "installed" ? install.pendingPluginPackage : null}
      onPendingPackageHandled={install.clearPendingPluginPackage}
      onInstalled={() => goToInstalled("plugins")}
    />
  );

  // 已装载页复用的 skill 网格（合集堆叠 + 散装）。
  const loadedSkillsGrid = (
    <LoadedSkillsWithBundles
      skills={loadedSkills}
      skillRegistrations={skillRegistrations}
      onToggle={handleToggle}
      onRequestUninstall={uninstall.requestLoadedUninstall}
      onOpen={setDetailSkill}
      onSkillsChanged={async () => {
        await loadSkills();
        emitSkillsChanged();
      }}
    />
  );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface text-fg">
      <AbilityCenterNavigation
        section={section}
        domain={domain}
        skillTab={skillTab}
        syncing={loading}
        onSectionChange={(next) => {
          if (next === section) return;
          // 切分段时带着当前能力域走：看插件的人切过去应该还在看插件。
          if (next === "loaded") setLoadedFilter(domain);
          else if (next === "center") setCenterTab(domain);
          setSection(next);
        }}
        onDomainChange={(next) => {
          if (section === "loaded") setLoadedFilter(next);
          else if (section === "center") setCenterTab(next);
        }}
        onSkillTabChange={setSkillTab}
        onSync={() => void handleSync()}
        installBusy={install.routingInstall}
        onToggleInstall={() => {
          if (domain === "plugins") {
            setPluginInstallRequestKey((key) => key + 1);
          } else if (domain === "all") {
            void install.installByFile();
          } else {
            setShowLocalInstall((visible) => !visible);
          }
        }}
        installLabel={
          domain === "plugins"
            ? tKb("plugins.install")
            : domain === "all"
              ? t("action.installAbility")
              : t("action.install")
        }
      />
      <div className={`min-h-0 flex-1 space-y-5 overflow-y-auto ${PAGE_BODY_PADDING_CLASS}`}>
        {/* 企业目录使用独立 UB 同步链路与错误状态，不展示旧 Skill 市场的离线缓存提示。 */}
        {offline && section !== "enterprise" && (
          <InlineAlert
            tone="warning"
            role="status"
            icon={<WifiOff size={14} />}
            className="rounded-xl shadow-sm"
          >
            {t("offline.banner")}
          </InlineAlert>
        )}

        {install.installRouteError && (
          <InlineAlert tone="danger" role="alert" className="rounded-xl">
            {install.installRouteError}
          </InlineAlert>
        )}

        {/* Unified install panel */}
        {domain === "skills" && showLocalInstall && (
          <SkillInstallPanel
            initialZipPath={install.pendingSkillZip}
            onInitialZipHandled={install.clearPendingSkillZip}
            onClose={() => {
              setShowLocalInstall(false);
              install.clearPendingSkillZip();
            }}
            onInstalled={() => goToInstalled("skills")}
            installedSkillNames={new Set(skills.map((s) => s.name))}
          />
        )}

        {/* Section content */}
        {section === "loaded" ? (
          <AbilityLoadedSection
            filter={loadedFilter}
            loading={!skillsLoaded || loading}
            hasSkills={loadedSkills.length > 0}
            skillsGrid={loadedSkillsGrid}
            pluginSection={renderPluginSection("installed")}
            mcpSection={mcpSection}
          />
        ) : section === "enterprise" ? (
          // 目录是 UB 授权的权威集合；账号/企业切换时强制重建，绝不复用旧作用域状态。
          <TEAM_SKILL_UI.EnterpriseSkillSection key={authScopeRevision} />
        ) : overviewMode ? (
          <AbilityOverviewSection marketplace={mp} thirdparty={tp} />
        ) : centerTab === "skills" ? (
          <AbilitySkillCatalog
            skillTab={skillTab}
            allSearch={allSearch}
            onAllSearchChange={(value) => {
              setAllSearch(value);
              if (!value.trim()) void runAllSearch("");
            }}
            onAllSearchSubmit={(value) => void runAllSearch(value)}
            showMarketplace={showMarketplace}
            showThirdparty={showThirdparty}
            offline={offline}
            marketplace={mp}
            thirdparty={tp}
          />
        ) : isLocalAbilityDomain(centerTab) ? (
          mcpSection
        ) : (
          renderPluginSection("catalog")
        )}
      </div>

      {detailSkill && (
        <LoadedSkillDetailModal
          skill={detailSkill}
          onClose={() => setDetailSkill(null)}
          onSaved={loadSkills}
        />
      )}

      <SkillUninstallDialogs
        pending={uninstall.pendingUninstall}
        confirming={uninstall.uninstallConfirming}
        onCancel={uninstall.cancelUninstall}
        onConfirm={(action) => void uninstall.confirmUninstall(action)}
      />
    </div>
  );
}
