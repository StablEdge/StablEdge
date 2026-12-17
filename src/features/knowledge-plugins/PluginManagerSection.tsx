import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Settings2, Store } from "../../shared/ui/icons";
import type { PluginManifest } from "../../generated/commands";
import { formatList } from "../../i18n/formatters";
import type { PluginInstallGrantSelection } from "../../platform/commands";
import { PLUGIN_TYPES, type PluginType } from "../../entities/knowledge-plugin/constants";
import { pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { pickFilePath } from "../../platform/dialog";
import { openPluginSettings } from "./pluginSettingsNav";
import { logger } from "../../platform/log";
import { useAbilityHighlightCheck } from "../../stores/abilityHighlightStore";
import { previewPluginPackage } from "../../platform/pluginWorkspace";
import { usePluginWorkspaceStore } from "../plugin-workspace";
import { listPlugins, setPluginEnabled, uninstallPlugin } from "./api";
import { PluginErrorBoundary } from "./PluginErrorBoundary";
import { PreviewConfirmDialog } from "../../shared/ui/PreviewConfirmDialog";
import { PluginCard, PluginDetailModal } from "./PluginCard";
import { PluginInstallPreview } from "./PluginInstallPreview";
import {
  installAndSaveLaunchMode,
  installReviewDefaults,
  openInstallMainWindows,
  type PluginInstallReviewDefaults,
} from "./pluginInstallLaunch";
import type { PluginInstallLaunchMode } from "./pluginInstallLaunchModel";
import { useLocalModePrompt } from "./useLocalModePrompt";
import { pluginErrorMessage } from "./pluginError";
import { isErrorCode } from "../../platform/invoke";
import { ERROR_CODE } from "../../platform/errorCodes";
import { formatPluginTypeLabel } from "../../entities/knowledge-plugin/permissionLabels";
import {
  ABILITY_CATALOG_GRID_CLASS,
  AbilityCatalogEmpty,
  AbilityCatalogLoading,
  AbilityCatalogSearch,
} from "../skills/AbilityCatalogPrimitives";

const TYPE_FILTER_ALL = "all";
const PLUGIN_SKELETON_COUNT = 4;
type TypeFilter = PluginType | typeof TYPE_FILTER_ALL;
const TYPE_FILTERS: readonly TypeFilter[] = [TYPE_FILTER_ALL, ...PLUGIN_TYPES];

/**
 * 能力中心「已装载 → 插件」：已安装插件以卡片呈现（与 Skills / CLI 卡片
 * 同一视觉基准），安装 / 启停 / 卸载都在这里完成。
 *
 * 这里只管理通用插件安装、启停和卸载，不提供知识库专用连接流程。
 */
export function PluginManagerSection({
  mode = "installed",
  installRequestKey = 0,
  pendingPackage = null,
  onPendingPackageHandled,
  onInstalled,
}: {
  mode?: "installed" | "catalog";
  installRequestKey?: number;
  /**
   * 外部（能力页顶部的「安装能力」）已经选好文件并判定为插件包时直接送进来，
   * 免得再弹一次文件框、再解析一次清单。每次投递都是新对象，靠引用变化触发。
   */
  pendingPackage?: { path: string; manifest: PluginManifest } | null;
  /** 已接手投递；调用方据此清空，避免切换能力域重挂载时把同一个包再弹一次。 */
  onPendingPackageHandled?: () => void;
  onInstalled?: () => void;
}) {
  const { t, i18n } = useTranslation("kb");
  const { t: tSkills } = useTranslation("skills");
  const [plugins, setPlugins] = useState<KnowledgePlugin[]>([]);
  // 首次读完之前列表是空的，不区分的话会先闪一下「没有插件」再出卡片。
  const [pluginsLoaded, setPluginsLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>(TYPE_FILTER_ALL);
  const [installPreview, setInstallPreview] = useState<
    ({ path: string; manifest: PluginManifest } & PluginInstallReviewDefaults) | null
  >(null);
  // 卸载走显式危险确认对话框（原生 window.confirm 太轻、且"保留数据"二连问
  // 容易被误读成删除后的提示）；retainData 默认保留，勾选状态随对话框重置。
  const [pendingRemove, setPendingRemove] = useState<KnowledgePlugin | null>(null);
  const [pendingEnable, setPendingEnable] = useState<{
    plugin: KnowledgePlugin;
    conflicts: string[];
  } | null>(null);
  const [detailPlugin, setDetailPlugin] = useState<KnowledgePlugin | null>(null);
  const [retainData, setRetainData] = useState(true);
  const catalogMode = mode === "catalog";
  const isHighlighted = useAbilityHighlightCheck();
  const localMode = useLocalModePrompt();

  const refresh = useCallback(async () => {
    try {
      const nextPlugins = await listPlugins();
      setPlugins(nextPlugins);
      setDetailPlugin((current) =>
        current
          ? (nextPlugins.find((plugin) => plugin.pluginId === current.pluginId) ?? null)
          : null,
      );
      setError(null);
    } catch (reason) {
      logger.error("[knowledge-plugins] manager refresh failed", reason);
      setError(t("plugins.error.refresh"));
    } finally {
      setPluginsLoaded(true);
    }
  }, [t]);

  useEffect(() => {
    if (!catalogMode) {
      void refresh();
    }
  }, [catalogMode, refresh]);

  const run = useCallback(
    async (key: string, operation: () => Promise<void>) => {
      setBusy(key);
      setError(null);
      try {
        await operation();
        if (!catalogMode) {
          await refresh();
        }
        await usePluginWorkspaceStore.getState().refresh();
      } catch (reason) {
        logger.error("[knowledge-plugins] manager operation failed", reason);
        setError(pluginErrorMessage(reason, t));
      } finally {
        setBusy(null);
      }
    },
    [catalogMode, refresh, t],
  );

  const prepareInstallPreview = useCallback(
    async (path: string, manifest: PluginManifest) => {
      // 建立预览时重新读取安装记录，避免 catalog mode 尚未加载列表，或列表中的
      // grant 已被其它入口修改。读取失败时仅可回退到本组件已知记录。
      let currentPlugins = plugins;
      try {
        currentPlugins = await listPlugins();
        setPlugins(currentPlugins);
      } catch (reason) {
        if (currentPlugins.length === 0) throw reason;
      }
      const installed = currentPlugins.find((plugin) => plugin.pluginId === manifest.plugin_id);
      setInstallPreview({ path, manifest, ...installReviewDefaults(installed) });
    },
    [plugins],
  );

  const installPackage = useCallback(async () => {
    const path = await pickFilePath({
      title: t("plugins.dialog.pickPackage"),
      filters: [{ name: "StablEdge Plugin", extensions: ["zip", "seplugin"] }],
    });
    if (!path) return;
    await run("preview-install", async () => {
      const manifest = await previewPluginPackage(path);
      await prepareInstallPreview(path, manifest);
    });
  }, [prepareInstallPreview, run, t]);

  const confirmInstall = async (
    grantedOptionalPermissions: PluginInstallGrantSelection[],
    enableAfterInstall: boolean,
    approveTrustedWorkers: boolean,
    launchMode: PluginInstallLaunchMode | null,
  ) => {
    if (!installPreview) return;
    const { manifest } = installPreview;
    const pluginId = manifest.plugin_id;
    let installed = false;
    let enabled = false;
    // 发布者验签由宿主在 `plugin_install` 里按密钥层级自解（官方 → 本机创作者 →
    // 受信任发布者库），前端不需要也不该替它挑安装口径。
    // 启动方式在安装成功后就保存，与是否启用、启用是否成功无关。
    await run("install", async () => {
      await installAndSaveLaunchMode(
        { path: installPreview.path, selection: grantedOptionalPermissions, approveTrustedWorkers },
        { pluginId, manifest, launchMode },
      );
      setInstallPreview(null);
      installed = true;
    });
    if (!installed) return;
    if (enableAfterInstall) {
      await run(`enable:${pluginId}`, async () => {
        const plugin = (await listPlugins()).find((item) => item.pluginId === pluginId);
        if (plugin && !(await localMode.ensure(plugin))) return;
        await setPluginEnabled(pluginId, true);
        enabled = true;
      });
    }
    if (enabled) await openInstallMainWindows({ pluginId, manifest });
    onInstalled?.();
  };

  // 只有"代次比本实例已处理过的更新"才开文件框。ref 以挂载时的代次初始化，
  // 这样切走再切回导致的重挂载不会用旧代次重放一次选择文件——那正是"莫名弹出
  // 文件夹"的来源。
  const handledInstallRequest = useRef(installRequestKey);

  useEffect(() => {
    if (installRequestKey <= 0 || installRequestKey === handledInstallRequest.current) return;
    handledInstallRequest.current = installRequestKey;
    void installPackage();
  }, [installRequestKey, installPackage]);

  // 外部已判定好的插件包：直接进权限审阅弹窗，不重弹文件框。ref 记住已接手的那次
  // 投递——回调是调用方每次渲染新建的闭包，只靠依赖数组会在用户取消预览后又弹回来。
  const handledPendingPackage = useRef<typeof pendingPackage>(null);

  useEffect(() => {
    if (!pendingPackage || handledPendingPackage.current === pendingPackage) return;
    handledPendingPackage.current = pendingPackage;
    void prepareInstallPreview(pendingPackage.path, pendingPackage.manifest)
      .then(() => onPendingPackageHandled?.())
      .catch((reason) => {
        logger.error("[knowledge-plugins] pending package preview failed", reason);
        setError(pluginErrorMessage(reason, t));
        onPendingPackageHandled?.();
      });
  }, [onPendingPackageHandled, pendingPackage, prepareInstallPreview, t]);

  const remove = (plugin: KnowledgePlugin) => {
    setRetainData(true);
    setPendingRemove(plugin);
  };

  const refreshPermissions = useCallback(async () => {
    await refresh();
    await usePluginWorkspaceStore.getState().refresh();
  }, [refresh]);

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    const target = pendingRemove;
    await run(`uninstall:${target.pluginId}`, async () => {
      await uninstallPlugin(target.pluginId, !retainData);
      setPendingRemove(null);
    });
  };

  const togglePlugin = async (plugin: KnowledgePlugin, enable: boolean) => {
    if (!enable) {
      await run(`toggle:${plugin.pluginId}`, () => setPluginEnabled(plugin.pluginId, false));
      return;
    }
    setBusy(`toggle:${plugin.pluginId}`);
    setError(null);
    try {
      if (!(await localMode.ensure(plugin))) return;
      await setPluginEnabled(plugin.pluginId, true);
      await refresh();
      await usePluginWorkspaceStore.getState().refresh();
    } catch (reason) {
      if (isErrorCode(reason, ERROR_CODE.PLUGIN_TOPBAR_CONFLICT)) {
        setPendingEnable({
          plugin,
          conflicts: reason.details?.conflictingPluginIds ?? [],
        });
      } else {
        logger.error("[knowledge-plugins] enable failed", reason);
        setError(pluginErrorMessage(reason, t));
      }
    } finally {
      setBusy(null);
    }
  };

  const confirmReplaceTopbarPlugins = async () => {
    if (!pendingEnable) return;
    const target = pendingEnable.plugin;
    await run(`toggle:${target.pluginId}`, async () => {
      await setPluginEnabled(target.pluginId, true, true);
      setPendingEnable(null);
    });
  };

  const domainLabel = tSkills("ability.tab.plugins");
  const visiblePlugins = plugins.filter((plugin) => {
    if (typeFilter !== TYPE_FILTER_ALL && plugin.pluginType !== typeFilter) return false;
    if (!catalogMode) return true;
    const query = search.trim().toLowerCase();
    return (
      !query ||
      pluginDisplayName(plugin, i18n.language).toLowerCase().includes(query) ||
      plugin.name.toLowerCase().includes(query) ||
      plugin.pluginId.toLowerCase().includes(query)
    );
  });

  return (
    <PluginErrorBoundary>
      <div className="space-y-4">
        {catalogMode && (
          <AbilityCatalogSearch
            value={search}
            onChange={setSearch}
            placeholder={tSkills("pluginMarketplace.searchPlaceholder")}
          />
        )}

        {error && (
          <div className="rounded-xl bg-danger/10 px-3 py-2 text-caption text-danger">{error}</div>
        )}

        {!catalogMode && plugins.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-fg-muted">{t("plugins.filter.type")}</span>
            {TYPE_FILTERS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setTypeFilter(value)}
                aria-pressed={typeFilter === value}
                className={`rounded-full px-2.5 py-0.5 text-caption transition-colors ${
                  typeFilter === value
                    ? "bg-brand-500/10 text-brand-500"
                    : "bg-surface-active text-fg-muted hover:text-fg"
                }`}
              >
                {value === TYPE_FILTER_ALL
                  ? t("plugins.filter.all")
                  : formatPluginTypeLabel(value, t)}
              </button>
            ))}
          </div>
        )}

        {catalogMode ? (
          <AbilityCatalogEmpty
            icon={<Store size={48} strokeWidth={1.5} />}
            title={tSkills("pluginMarketplace.empty")}
            hint={tSkills("pluginMarketplace.subtitle")}
          />
        ) : (
          <>
            {!pluginsLoaded ? (
              <AbilityCatalogLoading count={PLUGIN_SKELETON_COUNT} leading />
            ) : visiblePlugins.length > 0 ? (
              <div className={ABILITY_CATALOG_GRID_CLASS}>
                {visiblePlugins.map((plugin) => (
                  <PluginCard
                    key={plugin.pluginId}
                    plugin={plugin}
                    domainLabel={domainLabel}
                    busy={busy}
                    highlighted={isHighlighted("plugin", plugin.pluginId)}
                    onOpen={() => setDetailPlugin(plugin)}
                    onToggle={(target, enable) => void togglePlugin(target, enable)}
                    onRemove={remove}
                  />
                ))}
              </div>
            ) : (
              <AbilityCatalogEmpty
                icon={<Store size={48} strokeWidth={1.5} />}
                title={tSkills("pluginMarketplace.empty")}
              />
            )}

            {/* 创作模式、未签名安装、数据占用与 Worker 运维都搬到了设置 → 插件；
                这里只留一条指路，免得老用户在能力页反复找那几个开关。 */}
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-caption text-fg-muted">
              <Settings2 size={15} />
              <span className="min-w-0 flex-1">{t("plugins.settings.movedHint")}</span>
              <button
                type="button"
                onClick={openPluginSettings}
                className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-fg transition-colors hover:bg-surface-hover"
              >
                {t("plugins.settings.open")}
              </button>
            </div>
          </>
        )}

        {installPreview && (
          <PluginInstallPreview
            manifest={installPreview.manifest}
            confirming={busy === "install"}
            initialSelectedOptionalPermissions={installPreview.initialSelectedOptionalPermissions}
            onCancel={() => setInstallPreview(null)}
            currentLaunchMode={installPreview.currentLaunchMode}
            declinedOptionalPermissions={installPreview.declinedOptionalPermissions}
            onConfirm={(selection, enableAfterInstall, approveTrustedWorkers, launchMode) =>
              void confirmInstall(selection, enableAfterInstall, approveTrustedWorkers, launchMode)
            }
          />
        )}

        {detailPlugin && (
          <PluginDetailModal
            plugin={detailPlugin}
            busy={busy}
            onClose={() => setDetailPlugin(null)}
            onPermissionsChanged={refreshPermissions}
          />
        )}

        {pendingRemove && (
          <PreviewConfirmDialog
            title={t("plugins.uninstallDialog.title")}
            description={t("plugins.uninstallDialog.description", {
              name: pluginDisplayName(pendingRemove, i18n.language),
            })}
            cancelLabel={t("plugins.uninstallDialog.cancel")}
            confirmLabel={t("plugins.uninstallDialog.confirm")}
            danger
            confirming={busy === `uninstall:${pendingRemove.pluginId}`}
            onCancel={() => setPendingRemove(null)}
            onConfirm={() => void confirmRemove()}
          >
            <p className="break-all text-caption text-fg-muted">
              {pendingRemove.pluginId} · v{pendingRemove.version}
            </p>
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-caption text-fg">
              <input
                type="checkbox"
                checked={retainData}
                onChange={(event) => setRetainData(event.target.checked)}
                className="mt-0.5"
              />
              <span>{t("plugins.uninstallDialog.retainData")}</span>
            </label>
          </PreviewConfirmDialog>
        )}

        {pendingEnable && (
          <PreviewConfirmDialog
            title={t("plugins.topbarConflict.title", { defaultValue: "顶部栏分区冲突" })}
            description={t("plugins.topbarConflict.description", {
              defaultValue: "启用此插件将停用占用相同顶部栏分区的插件。",
            })}
            cancelLabel={t("plugins.uninstallDialog.cancel")}
            confirmLabel={t("plugins.topbarConflict.confirm", {
              defaultValue: "停用冲突插件并启用",
            })}
            confirming={busy === `toggle:${pendingEnable.plugin.pluginId}`}
            onCancel={() => setPendingEnable(null)}
            onConfirm={() => void confirmReplaceTopbarPlugins()}
          >
            <p className="break-all text-caption text-fg-muted">
              {formatList(pendingEnable.conflicts)}
            </p>
          </PreviewConfirmDialog>
        )}

        {localMode.dialog}
      </div>
    </PluginErrorBoundary>
  );
}
