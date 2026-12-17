import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, HardDrive } from "../../shared/ui/icons";
import type { PluginStorageOverview } from "../../generated/commands";
import { pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { logger } from "../../platform/log";
import { formatBytes } from "../../shared/format/bytes";
import { fetchPluginStorageOverview, openPluginDataDir } from "./api";

/**
 * 插件数据占用概览：总量、落盘位置与按插件的明细。
 *
 * 位置由同页「存储」区块的「插件数据位置」决定（默认 `{user_root}/plugindata`），这里只负责
 * 「让用户知道占了多少、在哪、谁占的」，配合卸载时的 purge 选项回收空间。
 *
 * 内边距按设置页行距给（唯一消费方是设置 → 插件里的 `SettingsSection`），自己不带
 * 外框与分隔线。
 */
export function PluginStorageSummary({ plugins }: { plugins: KnowledgePlugin[] }) {
  const { t, i18n } = useTranslation("kb");
  const [overview, setOverview] = useState<PluginStorageOverview | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchPluginStorageOverview()
      .then((value) => {
        if (cancelled) return;
        setOverview(value);
        setError(false);
      })
      .catch((reason) => {
        logger.error("[knowledge-plugins] storage overview failed", reason);
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
    // 安装 / 卸载后父组件会刷新 plugins 列表，借数组身份变化触发重新统计。
  }, [plugins]);

  const nameOf = (pluginId: string) => {
    const plugin = plugins.find((candidate) => candidate.pluginId === pluginId);
    return plugin ? pluginDisplayName(plugin, i18n.language) : pluginId;
  };

  const entries = overview?.plugins.filter((entry) => entry.bytes > 0) ?? [];

  return (
    <div className="px-4 py-3.5">
      <div className="flex items-center gap-2 text-caption text-fg-muted">
        <HardDrive size={15} />
        <span className="flex-1">{t("plugins.storage.title")}</span>
        {error ? (
          <span className="text-danger">{t("plugins.storage.error")}</span>
        ) : (
          <span className="text-fg">{overview ? formatBytes(overview.total_bytes) : "…"}</span>
        )}
        {overview && (
          <button
            type="button"
            onClick={() => void openPluginDataDir(overview.data_root)}
            title={overview.data_root}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            <FolderOpen size={14} />
            {t("plugins.storage.open")}
          </button>
        )}
      </div>
      {entries.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {entries.map((entry) => (
            <li
              key={entry.plugin_id}
              className="flex items-center justify-between gap-2 text-caption text-fg-muted"
            >
              <span className="truncate" title={entry.plugin_id}>
                {nameOf(entry.plugin_id)}
              </span>
              <span className="shrink-0">{formatBytes(entry.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
