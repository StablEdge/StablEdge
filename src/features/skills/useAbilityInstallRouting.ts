import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { pickFilePath } from "../../platform/dialog";
import { logger } from "../../platform/log";
import { useAbilityInstallRequestStore } from "../../stores/abilityInstallRequestStore";
import type { PluginManifest } from "../../generated/commands";
import { pluginErrorMessage } from "../knowledge-plugins/pluginError";
import { ABILITY_ARCHIVE_EXTENSIONS, routeAbilityInstall } from "./abilityInstallRoute";
import type { AbilityDomain, AbilitySection } from "./AbilityCenterNavigation";

/**
 * 按文件安装：一条链路同时收技能与插件，由文件自己说明它是什么
 * （判定依据见 {@link routeAbilityInstall}）。除了顶部「安装能力」按钮，聊天里的
 * 插件包产物卡片也走这里——安装必须落在能力页的权限审阅弹窗上。
 *
 * 判定后的投递：命中插件走 `pendingPluginPackage`，命中技能走 `pendingSkillZip`，
 * 两者都跳到对应能力域后由那一侧的面板接手。
 */
export function useAbilityInstallRouting({
  setSection,
  setLoadedFilter,
  setShowLocalInstall,
}: {
  setSection: (section: AbilitySection) => void;
  setLoadedFilter: (domain: AbilityDomain) => void;
  setShowLocalInstall: (visible: boolean) => void;
}) {
  const { t } = useTranslation("skills");
  const { t: tKb } = useTranslation("kb");
  const [pendingPluginPackage, setPendingPluginPackage] = useState<{
    path: string;
    manifest: PluginManifest;
  } | null>(null);
  const [pendingSkillZip, setPendingSkillZip] = useState<string | null>(null);
  const [routingInstall, setRoutingInstall] = useState(false);
  const [installRouteError, setInstallRouteError] = useState<string | null>(null);

  const installFromPath = useCallback(
    async (path: string) => {
      if (routingInstall) return;
      setInstallRouteError(null);
      setRoutingInstall(true);
      try {
        const route = await routeAbilityInstall(path);
        // 判定结果直接体现为跳到对应能力域：用户点一个笼统的"安装能力"，至少要看见
        // 系统认为这是个什么。
        setSection("loaded");
        if (route.target === "plugin") {
          setPendingSkillZip(null);
          setShowLocalInstall(false);
          setLoadedFilter("plugins");
          setPendingPluginPackage({ path: route.path, manifest: route.manifest });
        } else {
          setPendingPluginPackage(null);
          setLoadedFilter("skills");
          setPendingSkillZip(route.path);
          setShowLocalInstall(true);
        }
      } catch (reason) {
        logger.error("[AbilityCenter] 安装能力：文件判定失败", reason);
        setInstallRouteError(pluginErrorMessage(reason, tKb));
      } finally {
        setRoutingInstall(false);
      }
    },
    [routingInstall, tKb, setSection, setLoadedFilter, setShowLocalInstall],
  );

  /** 顶部「安装能力」：技能域 / 插件域各自的安装按钮行为不变。 */
  const installByFile = async () => {
    if (routingInstall) return;
    setInstallRouteError(null);
    let path: string | null;
    try {
      path = await pickFilePath({
        title: t("install.abilityDialogTitle"),
        filters: [{ name: "StablEdge Ability", extensions: ABILITY_ARCHIVE_EXTENSIONS }],
      });
    } catch (reason) {
      // 对话框自己起不来时也要有话说，否则按钮只是"点了没反应"。
      logger.error("[AbilityCenter] 安装能力：文件对话框失败", reason);
      setInstallRouteError(pluginErrorMessage(reason, tKb));
      return;
    }
    if (!path) return;
    await installFromPath(path);
  };

  // 产物卡片投递过来的安装请求（`abilityInstallRequestStore`）：先清请求再开工，
  // 免得判定期间的重渲染把同一个文件重复投一遍。
  const abilityInstallPath = useAbilityInstallRequestStore((s) => s.path);
  const clearAbilityInstallRequest = useAbilityInstallRequestStore((s) => s.clearRequest);
  useEffect(() => {
    if (!abilityInstallPath) return;
    clearAbilityInstallRequest();
    void installFromPath(abilityInstallPath);
  }, [abilityInstallPath, clearAbilityInstallRequest, installFromPath]);

  return {
    pendingPluginPackage,
    clearPendingPluginPackage: () => setPendingPluginPackage(null),
    pendingSkillZip,
    clearPendingSkillZip: () => setPendingSkillZip(null),
    routingInstall,
    installRouteError,
    installByFile,
  };
}
