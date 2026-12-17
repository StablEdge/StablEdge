import { useTranslation } from "react-i18next";
import { FileText, Loader2 } from "../../../shared/ui/icons";
import { formatBytes } from "../../../shared/format/bytes";
import { useDirStats } from "../../../features/project-files/dir-stats/useDirStats";
import { DIR_STATS_LOWER_BOUND_PREFIX } from "../../../features/project-files/dir-stats/constants";

interface ProjectFileStatusBarProps {
  rootPath: string | null;
  /** 变化表示内容可能变了；实际统计按冷却期合并，见 `useDirStats`。 */
  refreshKey?: number;
}

/**
 * 项目文件面板底部状态条：左侧展示当前项目根的文件数量与总体积（经
 * `storage_directory_size` 递归统计，宿主侧 `spawn_blocking` 不阻塞）。
 * Git 分支与用户身份已提升到窗口父容器的 `AppGitStatusBar`，这里不再重复展示。
 * 宿主统计有预算，超出时数字是下限，两项前面都加「≥」。
 */
export function ProjectFileStatusBar({ rootPath, refreshKey = 0 }: ProjectFileStatusBarProps) {
  const { t } = useTranslation("workspace");
  const { stats, loading } = useDirStats(rootPath, refreshKey);
  const bound = stats?.truncated ? DIR_STATS_LOWER_BOUND_PREFIX : "";

  return (
    <div className="shrink-0 h-8 flex items-center gap-3 border-t border-line px-2 text-body text-fg-muted">
      <div className="min-w-0 flex-1 flex items-center gap-3 overflow-hidden">
        {!rootPath ? (
          <span className="truncate">{t("files.status.noProject")}</span>
        ) : loading && !stats ? (
          <span className="flex items-center gap-1.5">
            <Loader2 size={13} className="animate-spin" />
            {t("files.status.counting")}
          </span>
        ) : stats ? (
          <>
            <span className="shrink-0 flex items-center gap-1">
              <FileText size={13} />
              {bound}
              {stats.fileCount} {t("files.status.filesUnit")}
            </span>
            <span className="shrink-0">
              {bound}
              {formatBytes(stats.totalBytes)}
            </span>
          </>
        ) : (
          <span className="truncate">{t("files.status.unavailable")}</span>
        )}
      </div>
    </div>
  );
}
