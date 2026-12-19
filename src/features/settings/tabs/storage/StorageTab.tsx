import { useTranslation } from "react-i18next";
import { GlobalFolderSettingsControl } from "../../../global-folder/GlobalFolderSettingsControl";
import { hostHasEntry, PLUGIN_BLOB_QUOTA_ENTRY, PLUGIN_DATA_LOCATION_ENTRY } from "../../hostPages";
import { SettingsPageNote } from "../../ui/SettingsPageLink";
import { SettingsStatusLine, SettingsTabLayout } from "../../ui/SettingsRows";
import { useTransientMessage } from "../../ui/useTransientMessage";
import { DataRecoverySection } from "../data-recovery/DataRecoverySection";
import { LaunchIntegrityNotice } from "../data-recovery/LaunchIntegrityNotice";
import { KnowledgeBaseSection } from "./KnowledgeBaseSection";
import { StorageOverviewSection } from "./StorageOverviewSection";
import { ResetUserDataSection } from "./ResetUserDataSection";

/**
 * 「数据与存储」组：数据落在磁盘哪里、占多少、怎么回收、怎么找回。
 *
 * 原「存储」「数据找回」两页在这里合并，按设计稿分成 占用 / 位置 / 空间与清理 /
 * 数据找回 / 危险操作 五页。「导出对话数据」是排障用的（不是备份），挪到了「高级与诊断 › 诊断」。插件的数据位置和文件上限收回「系统与插件 › 插件
 * › 存储」，「位置」「空间与清理」两页末尾各留一行指路链接（`PluginStorageNote`）。
 * 迁移的部分成功提示较长（含路径），状态行统一给 6 秒阅读时间。
 *
 * 升级后的数据异常提示（`LaunchIntegrityNotice`，X10）按设计稿放在「占用」和「数据找回」
 * 两页顶部：只在有未确认的异常时渲染，每页只有这一处（数据找回小节里不再带）。
 *
 * 插件数据位置、插件存储配额两块在不开放插件的系统上不画（登记在 `settings/hostPages.ts`）。
 */

/** 数据与存储 › 占用。 */
export function StorageUsagePage() {
  const { message, tone, show } = useTransientMessage(6000);
  return (
    <SettingsTabLayout>
      <LaunchIntegrityNotice />
      <StorageOverviewSection part="usage" onResult={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 挪走的插件存储项在原页留的指路。 */
function PluginStorageNote() {
  const { t } = useTranslation("kb");
  return (
    <SettingsPageNote
      i18nKey="storage.pluginMoved"
      page="system.plugins"
      section={t("plugins.storage.sectionTitle")}
    />
  );
}

/** 数据与存储 › 位置：全局工作目录、知识库位置。 */
export function StorageLocationPage() {
  const { message, tone, show } = useTransientMessage(6000);
  return (
    <SettingsTabLayout>
      <GlobalFolderSettingsControl />
      <KnowledgeBaseSection onResult={show} />
      <SettingsStatusLine message={message} tone={tone} />
      {hostHasEntry(PLUGIN_DATA_LOCATION_ENTRY) && <PluginStorageNote />}
    </SettingsTabLayout>
  );
}

/** 数据与存储 › 空间与清理：AI 运行时预算、产出保留与清理。 */
export function StorageCleanupPage() {
  const { message, tone, show } = useTransientMessage(6000);
  return (
    <SettingsTabLayout>
      <StorageOverviewSection part="cleanup" onResult={show} />
      <SettingsStatusLine message={message} tone={tone} />
      {hostHasEntry(PLUGIN_BLOB_QUOTA_ENTRY) && <PluginStorageNote />}
    </SettingsTabLayout>
  );
}

/** 数据与存储 › 数据找回：原「数据找回」。 */
export function DataExportPage() {
  const { message, tone, show } = useTransientMessage(6000);
  return (
    <SettingsTabLayout>
      <LaunchIntegrityNotice />
      <DataRecoverySection onResult={show} />
      <SettingsStatusLine message={message} tone={tone} />
    </SettingsTabLayout>
  );
}

/** 数据与存储 › 危险操作：重置当前账号数据。 */
export function StorageDangerPage() {
  return (
    <SettingsTabLayout>
      <ResetUserDataSection />
    </SettingsTabLayout>
  );
}
