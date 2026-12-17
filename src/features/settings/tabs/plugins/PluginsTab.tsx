import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgePlugin } from "../../../../entities/knowledge-plugin/model";
import { logger } from "../../../../platform/log";
import { listenPluginLifecycleEvent } from "../../../../platform/listen";
import { useConfigStore, type UserConfig } from "../../../../stores/configStore";
import { listPlugins } from "../../../knowledge-plugins/api";
import { PluginStorageSummary } from "../../../knowledge-plugins/PluginStorageSummary";
import { PluginStudioPanel } from "../../../plugin-studio/PluginStudioPanel";
import { PluginWorkerManager } from "../../../plugin-workers";
import { PluginNavVisibilitySettings } from "../../../plugin-pages";
import { PluginWindowList } from "../../../plugin-window";
import { WebAnyDeveloperToggle } from "../../../plugin-window/WebAnyDeveloperToggle";
import { FolderOpen } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { pickDirectoryPath } from "../../../../platform/dialog";
import { ConfirmModal } from "../../../../components/Layout/projectFiles/ConfirmModal";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsNumberRow,
  SettingsSection,
  SettingsStatusLine,
  SettingsTabLayout,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { settingsSearchTarget } from "../../ui/settingsSearchTarget";
import {
  transientSuccess,
  useTransientMessage,
  type TransientInput,
} from "../../ui/useTransientMessage";
import { migrateErrorMessage, migrateResultMessage } from "../storage/migrateMessages";

const MIB = 1024 * 1024;
const BLOB_ITEM_MIN_MIB = 1;
const BLOB_ITEM_MAX_MIB = 256;
const BLOB_TOTAL_MIN_MIB = 64;
const BLOB_TOTAL_MAX_MIB = 8192;
const BLOB_ITEM_DEFAULT_BYTES = 64 * MIB;
const BLOB_TOTAL_DEFAULT_BYTES = 512 * MIB;

/**
 * 插件的全局开关与运维面，按设置页新结构分到两处：
 * - 系统与插件 › 插件：未签名安装、导航入口、插件窗口、数据占用，以及「存储」区块里的
 *   插件数据位置与文件上限（`PluginsPage` / `PluginStorageSection`）。0.4.6 前后两项分别在
 *   「数据与存储 › 位置 / 自动清理」，那两页现在只留一行指路链接；
 * - 高级与诊断 › 插件开发：创建模式、Worker、任意网页（`PluginDevPage`）。
 *
 * 能力页只留装载 / 启停 / 卸载，跨插件的开关与运维统一收在设置里。
 */

/**
 * 写用户配置的公共壳：同一时刻只跑一次，失败就地显示原因；传了 `savedText`
 * 的在成功后闪一下灰字（上限会被夹取，不提示用户不知道存没存上）。`resultText` 按返回值给
 * 提示（迁移结果里有没做成的收尾时是红字）；`errorText` 按失败原因换文案。
 */
function usePluginConfigWriter(logTag: string) {
  const config = useConfigStore((s) => s.config);
  const [busy, setBusy] = useState(false);
  const { message, tone, show } = useTransientMessage();

  const run = async <T,>(
    action: () => Promise<T>,
    savedText?: string,
    texts?: {
      resultText?: (result: T) => TransientInput;
      errorText?: (reason: unknown) => string;
    },
  ) => {
    setBusy(true);
    try {
      const result = await action();
      if (texts?.resultText) show(texts.resultText(result));
      else if (savedText) show(transientSuccess(savedText));
    } catch (reason) {
      logger.error(`[settings/plugins] ${logTag} failed`, reason);
      if (texts?.errorText) show(texts.errorText(reason));
      else show(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const status = <SettingsStatusLine message={message} tone={tone} />;
  return { config, busy, status, run };
}

/** 系统与插件 › 插件。 */
export function PluginsPage() {
  const { t } = useTranslation("kb");
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const { config, busy, status, run } = usePluginConfigWriter("save allowUnsignedPlugins");
  const [plugins, setPlugins] = useState<KnowledgePlugin[]>([]);

  const refresh = useCallback(() => {
    listPlugins()
      .then(setPlugins)
      .catch((reason) => logger.error("[settings/plugins] list failed", reason));
  }, []);

  // 数据占用是按已装插件统计的，所以跟着注册表变更走：装 / 启停 / 卸载都会广播
  // `plugin_lifecycle_changed`（宿主 `emit_registry_changed`）。
  useEffect(() => {
    refresh();
    const off = listenPluginLifecycleEvent(refresh);
    return () => {
      void off.then((dispose) => dispose());
    };
  }, [refresh]);

  const setAllowUnsigned = (next: boolean) => {
    if (!config) return;
    void run(() => saveConfig({ allowUnsignedPlugins: next }));
  };

  return (
    <SettingsTabLayout>
      {/* 配置在 `AppShell` 就绪前不会渲染主界面，所以这里几乎总有值；仍按可空处理，
          免得配置读取失败时整页空白。 */}
      {/* 12-01：只有一行，不挂「安装与签名」小节标题（键仍登记在设置搜索里）。 */}
      {config && (
        <SettingsSection>
          <SettingsToggleRow
            title={t("plugins.creator.allowUnsigned")}
            description={t("plugins.creator.allowUnsignedHint")}
            checked={config.allowUnsignedPlugins}
            disabled={busy}
            onChange={setAllowUnsigned}
          />
        </SettingsSection>
      )}

      {status}

      <PluginNavVisibilitySettings />

      <PluginWindowList />

      <PluginStorageSection plugins={plugins} />
    </SettingsTabLayout>
  );
}

function clampBlobLimits(
  itemBytes: number,
  totalBytes: number,
  prefer: "item" | "total",
): Pick<UserConfig, "pluginBlobItemLimitBytes" | "pluginBlobTotalLimitBytes"> {
  let item = Math.min(BLOB_ITEM_MAX_MIB * MIB, Math.max(BLOB_ITEM_MIN_MIB * MIB, itemBytes));
  let total = Math.min(BLOB_TOTAL_MAX_MIB * MIB, Math.max(BLOB_TOTAL_MIN_MIB * MIB, totalBytes));
  if (total < item) {
    if (prefer === "item") total = item;
    else item = total;
  }
  return { pluginBlobItemLimitBytes: item, pluginBlobTotalLimitBytes: total };
}

/**
 * 系统与插件 › 插件 › 存储：插件数据目录（迁移由宿主完成）与插件 Blob 单文件 / 总量上限。
 * 「插件文件上限」不再单独成节，搜索跳过来时高亮两行上限（`settingsSearchTarget`）。
 * 12-01：原来无标题的「插件数据占用」和这一节同一主题分成两块，现在占用放在本节最上面。
 */
export function PluginStorageSection({ plugins }: { plugins: KnowledgePlugin[] }) {
  const { t } = useTranslation("kb");
  // 迁移结果与失败文案和知识库迁移共用 `settings` 命名空间的 `storage.migrate.*`。
  const { t: tSettings } = useTranslation("settings");
  const saveConfig = useConfigStore((s) => s.saveConfig);
  const updatePluginDataPath = useConfigStore((s) => s.updatePluginDataPath);
  const { config, busy, status, run } = usePluginConfigWriter("save plugin storage");
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const saved = t("plugins.storage.saved");

  if (!config) return null;

  // 选完目录先确认再迁移：迁移会搬动全部插件数据，点错了不该直接开搬。
  const pickPluginDataPath = async () => {
    const selected = await pickDirectoryPath({
      title: t("plugins.storage.pickTitle"),
      defaultPath: config.pluginDataPath ?? undefined,
    });
    if (!selected || selected === config.pluginDataPath) return;
    setPendingPath(selected);
  };

  const migrate = async (target: string) => {
    await run(() => updatePluginDataPath(target), undefined, {
      resultText: (result) =>
        migrateResultMessage(tSettings, result, t("plugins.storage.migrated")),
      errorText: (reason) => migrateErrorMessage(tSettings, reason),
    });
    setPendingPath(null);
  };

  const itemBytes = config.pluginBlobItemLimitBytes ?? BLOB_ITEM_DEFAULT_BYTES;
  const totalBytes = config.pluginBlobTotalLimitBytes ?? BLOB_TOTAL_DEFAULT_BYTES;
  // 另一项上限取写入时宿主的最新值，不用渲染时的快照。
  const saveItemLimit = (bytes: number) =>
    void run(
      () =>
        saveConfig((latest) => clampBlobLimits(bytes, latest.pluginBlobTotalLimitBytes, "item")),
      saved,
    );
  const saveTotalLimit = (bytes: number) =>
    void run(
      () =>
        saveConfig((latest) => clampBlobLimits(latest.pluginBlobItemLimitBytes, bytes, "total")),
      saved,
    );

  return (
    <>
      <SettingsSection title={t("plugins.storage.sectionTitle")} icon={<FolderOpen size={16} />}>
        <PluginStorageSummary plugins={plugins} />
        <SettingsControlRow
          title={t("plugins.storage.locationTitle")}
          description={config.pluginDataPath ?? t("plugins.storage.defaultLocation")}
        >
          <SettingsActionButton disabled={busy} onClick={() => void pickPluginDataPath()}>
            {busy ? <RingSpinner size={14} /> : t("plugins.storage.change")}
          </SettingsActionButton>
        </SettingsControlRow>
        <div
          className="divide-y divide-chat-divider"
          {...settingsSearchTarget([t("plugins.storage.quotaTitle")])}
        >
          <SettingsNumberRow
            title={t("plugins.storage.blobItemLimit")}
            description={t("plugins.storage.blobItemLimitHint")}
            value={Math.round(itemBytes / MIB)}
            min={BLOB_ITEM_MIN_MIB}
            max={BLOB_ITEM_MAX_MIB}
            disabled={busy}
            onCommit={(mib) => saveItemLimit(mib * MIB)}
          />
          <SettingsNumberRow
            title={t("plugins.storage.blobTotalLimit")}
            description={t("plugins.storage.blobTotalLimitHint")}
            value={Math.round(totalBytes / MIB)}
            min={BLOB_TOTAL_MIN_MIB}
            max={BLOB_TOTAL_MAX_MIB}
            disabled={busy}
            onCommit={(mib) => saveTotalLimit(mib * MIB)}
          />
        </div>
      </SettingsSection>
      {status}
      {pendingPath && (
        <ConfirmModal
          danger={false}
          title={t("plugins.storage.migrateConfirm.title")}
          message={t("plugins.storage.migrateConfirm.message", { path: pendingPath })}
          confirmLabel={t("plugins.storage.migrateConfirm.action")}
          confirming={busy}
          onConfirm={() => void migrate(pendingPath)}
          onCancel={() => setPendingPath(null)}
        />
      )}
    </>
  );
}

/** 高级与诊断 › 插件开发：创建模式、插件后台服务（Worker）、插件窗口打开任意网页。 */
export function PluginDevPage() {
  return (
    <SettingsTabLayout>
      <PluginStudioPanel />
      <PluginWorkerManager />
      <WebAnyDeveloperToggle />
    </SettingsTabLayout>
  );
}
